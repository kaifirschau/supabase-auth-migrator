#!/usr/bin/env -S node --enable-source-maps

/**
 * Supabase Auth migration script (TypeScript)
 *
 * WHAT THIS DOES
 *  - Connects to two Supabase Postgres databases (source & target) using `pg`
 *  - Reads users from `source.auth.users` in batches
 *  - Inserts them into `target.auth.users` while preserving hashed passwords (`encrypted_password`)
 *  - Skips users that already exist on the target (match-by email or id)
 *  - Copies selected identities (`google` and optionally `email`) into `target.auth.identities`
 *  - Ensures `instance_id` matches target project's auth instance (FK)
 *  - Uses transactions per user to keep partial failures isolated
 *
 * WHY DIRECT POSTGRES?
 *  - Password hashes only exist in the database (`auth.users.encrypted_password`).
 *    Supabase Admin API cannot retrieve them; copying DB rows preserves passwords.
 *
 * SAFE TO RUN MULTIPLE TIMES
 *  - Uses deterministic skipping and `ON CONFLICT DO NOTHING` for inserts.
 *
 * USAGE
 *  1) npm i -D typescript tsx @types/node
 *     npm i pg dotenv zod
 *  2) Create `.env` using the example below
 *  3) Run: npx tsx migrate-supabase-auth.ts
 *
 * ENV (.env example at bottom)
 */

import "dotenv/config";
import { Client, type ClientConfig } from "pg";
import { z } from "zod";

/* ---------------------------------- Types ---------------------------------- */

/**
 * Minimal shape of the columns we actually read from `auth.users`.
 * NOTE: Projects may have additional columns. We dynamically intersect columns
 * at runtime, but we keep a base interface for clarity / safety.
 */
interface AuthUserRow {
  id: string;
  email: string | null;
  encrypted_password: string | null; // null for pure OAuth users
  instance_id?: string; // present in most schemas
  created_at?: string;
  updated_at?: string;
  [key: string]: any; // allow extra columns discovered at runtime
}

/**
 * Minimal shape of the columns we use from `auth.identities`.
 * Again, schemas may vary slightly; we dynamically intersect columns,
 * but keep these documented.
 */
interface AuthIdentityRow {
  id?: string;
  user_id: string;
  provider: "google" | "email" | string;
  provider_id: string | null;
  identity_data: any; // JSONB column
  last_sign_in_at?: string | null;
  created_at?: string;
  updated_at?: string;
  [key: string]: any;
}

/** Helper to properly parse boolean env vars (handles "false", "0", empty, etc) */
const booleanFromEnv = z
  .string()
  .optional()
  .transform((val) => {
    if (!val || val === "" || val === "0" || val.toLowerCase() === "false") {
      return false;
    }
    return true;
  });

/** Parse an optional comma-separated list of UUIDs into a string array (or undefined). */
const optionalIdList = z
  .string()
  .optional()
  .transform((val) => {
    if (!val || val.trim() === "") return undefined;
    return val
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  });

/** Runtime-validated configuration derived from environment variables. */
const EnvSchema = z.object({
  SOURCE_DB_URL: z.string().url(),
  TARGET_DB_URL: z.string().url(),
  BATCH_SIZE: z.coerce.number().int().positive().default(500),
  MATCH_ON: z.enum(["email", "id"]).default("email"),
  MIGRATE_GOOGLE_IDENTITY: booleanFromEnv.default(true),
  MIGRATE_EMAIL_IDENTITY: booleanFromEnv.default(true),
  DRY_RUN: booleanFromEnv.default(false),
  USER_IDS: optionalIdList,
});

type Env = z.infer<typeof EnvSchema>;

/* ------------------------------- Configuration ------------------------------ */

/** Load + validate env with good error messages. */
function loadEnv(): Env {
  const parsed = EnvSchema.safeParse(process.env);
  if (!parsed.success) {
    console.error("❌ Invalid environment configuration:");
    for (const issue of parsed.error.issues) {
      console.error(` - ${issue.path.join(".")} ${issue.message}`);
    }
    process.exit(1);
  }
  return parsed.data;
}

/** Build a pg Client with SSL suitable for Supabase. */
function makeClient(url: string): Client {
  const cfg: ClientConfig = {
    connectionString: url,
    ssl: { rejectUnauthorized: false }, // Supabase-managed certs
  };
  return new Client(cfg);
}

/* --------------------------------- Helpers --------------------------------- */

/** Fetch column metadata for schema.table (we use this to build dynamic SELECT/INSERT). */
async function getColumns(client: Client, schema: string, table: string) {
  const { rows } = await client.query<{
    column_name: string;
    is_generated: "ALWAYS" | "NEVER";
    is_nullable: "YES" | "NO";
    column_default: string | null;
  }>(
    `
    SELECT column_name, is_generated, is_nullable, column_default
    FROM information_schema.columns
    WHERE table_schema = $1 AND table_name = $2
    ORDER BY ordinal_position
    `,
    [schema, table]
  );
  return rows;
}

/**
 * Intersect source and target columns, excluding generated columns.
 * We only insert into columns that exist on both sides and aren't generated.
 */
function intersectInsertableColumns(
  srcCols: { column_name: string; is_generated: "ALWAYS" | "NEVER" }[],
  dstCols: { column_name: string; is_generated: "ALWAYS" | "NEVER" }[]
): string[] {
  const dstSet = new Set(
    dstCols.filter((c) => c.is_generated === "NEVER").map((c) => c.column_name)
  );
  return srcCols
    .filter((c) => c.is_generated === "NEVER" && dstSet.has(c.column_name))
    .map((c) => c.column_name);
}

/** Count total users on the source (optionally filtered to a set of IDs). */
async function countSourceUsers(
  source: Client,
  userIds?: string[]
): Promise<number> {
  if (userIds?.length) {
    const { rows } = await source.query<{ n: string }>(
      `SELECT COUNT(*)::int AS n FROM auth.users WHERE id = ANY($1::uuid[])`,
      [userIds]
    );
    return Number(rows[0]!.n);
  }
  const { rows } = await source.query<{ n: string }>(
    `SELECT COUNT(*)::int AS n FROM auth.users`
  );
  return Number(rows[0]!.n);
}

/** Fetch a batch of users with explicit column list (optionally filtered to a set of IDs). */
async function fetchUserBatch(
  source: Client,
  columns: string[],
  limit: number,
  offset: number,
  userIds?: string[]
): Promise<AuthUserRow[]> {
  const colList = columns.map((c) => `"${c}"`).join(", ");
  if (userIds?.length) {
    const { rows } = await source.query<AuthUserRow>(
      `SELECT ${colList}
       FROM auth.users
       WHERE id = ANY($3::uuid[])
       ORDER BY created_at ASC, id ASC
       LIMIT $1 OFFSET $2`,
      [limit, offset, userIds]
    );
    return rows;
  }
  const { rows } = await source.query<AuthUserRow>(
    `SELECT ${colList}
     FROM auth.users
     ORDER BY created_at ASC, id ASC
     LIMIT $1 OFFSET $2`,
    [limit, offset]
  );
  return rows;
}

/** Does a user already exist on target (by email or id)? */
async function userExists(
  target: Client,
  matchOn: "email" | "id",
  value: string | null
): Promise<{ id: string; email: string | null } | null> {
  if (matchOn === "email") {
    if (!value) return null;
    const { rows } = await target.query<{ id: string; email: string | null }>(
      `SELECT id, email FROM auth.users WHERE lower(email) = lower($1) LIMIT 1`,
      [value]
    );
    return rows[0] || null;
  } else {
    const { rows } = await target.query<{ id: string; email: string | null }>(
      `SELECT id, email FROM auth.users WHERE id = $1 LIMIT 1`,
      [value]
    );
    return rows[0] || null;
  }
}

/** Look up target instance id (auth.instances FK). */
async function getTargetInstanceId(target: Client): Promise<string> {
  const { rows } = await target.query<{ id: string }>(
    `SELECT id FROM auth.instances LIMIT 1`
  );
  if (!rows.length) throw new Error("Target auth.instances is empty.");
  return rows[0]!.id;
}

/** Build an INSERT ... ON CONFLICT DO NOTHING statement for a row. */
function buildInsert(
  fqTable: string, // e.g. auth.users
  columns: string[], // insertable columns
  row: Record<string, any>, // source row
  overrides: Record<string, any> = {} // per-column overrides
): { sql: string; values: any[] } {
  const names: string[] = [];
  const placeholders: string[] = [];
  const values: any[] = [];

  columns.forEach((c, i) => {
    names.push(`"${c}"`);
    const v = Object.prototype.hasOwnProperty.call(overrides, c)
      ? overrides[c]
      : row[c];
    values.push(v);
    placeholders.push(`$${i + 1}`);
  });

  const sql = `INSERT INTO ${fqTable} (${names.join(", ")})
               VALUES (${placeholders.join(", ")})
               ON CONFLICT DO NOTHING`;
  return { sql, values };
}

/** Fetch identities for a user from source for selected providers. */
async function fetchIdentitiesForUser(
  source: Client,
  identityCols: string[],
  userId: string,
  providers: string[]
): Promise<AuthIdentityRow[]> {
  const colList = identityCols.map((c) => `"${c}"`).join(", ");
  const { rows } = await source.query<AuthIdentityRow>(
    `SELECT ${colList}
       FROM auth.identities
      WHERE user_id = $1
        AND provider = ANY($2::text[])`,
    [userId, providers]
  );
  return rows;
}

/** Check if a specific (provider, provider_id) already exists on target. */
async function identityExists(
  target: Client,
  provider: string,
  providerId: string
): Promise<boolean> {
  const { rows } = await target.query<{ exists: boolean }>(
    `SELECT EXISTS(
       SELECT 1
       FROM auth.identities
       WHERE provider = $1 AND provider_id = $2
     ) AS exists`,
    [provider, providerId]
  );
  return rows[0]?.exists ?? false;
}

/* ----------------------------------- Main ----------------------------------- */

async function main(): Promise<void> {
  const env = loadEnv();

  // 1) Connect both DBs
  const source = makeClient(env.SOURCE_DB_URL);
  const target = makeClient(env.TARGET_DB_URL);
  await source.connect();
  await target.connect();
  console.log("✅ Connected to source & target.");

  // 2) Discover schemas/columns on both sides (robust to minor differences)
  const [srcUserCols, dstUserCols] = await Promise.all([
    getColumns(source, "auth", "users"),
    getColumns(target, "auth", "users"),
  ]);
  let userCols = intersectInsertableColumns(srcUserCols, dstUserCols);

  // Ensure `encrypted_password` is included when available on target (so passwords are preserved).
  if (
    !userCols.includes("encrypted_password") &&
    dstUserCols.some((c) => c.column_name === "encrypted_password")
  ) {
    userCols.push("encrypted_password");
  }

  // identities
  const [srcIdCols, dstIdCols] = await Promise.all([
    getColumns(source, "auth", "identities"),
    getColumns(target, "auth", "identities"),
  ]);
  let identityCols = intersectInsertableColumns(srcIdCols, dstIdCols);

  // Ensure key identity columns are present in INSERT list if they exist on target.
  const preferredIdentityCols = [
    "id",
    "user_id",
    "provider",
    "provider_id",
    "identity_data",
    "created_at",
    "updated_at",
    "last_sign_in_at",
  ];
  for (const c of preferredIdentityCols) {
    if (
      !identityCols.includes(c) &&
      dstIdCols.some((d) => d.column_name === c && d.is_generated === "NEVER")
    ) {
      identityCols.push(c);
    }
  }

  // 3) FK requirement: insert `instance_id` matching target project
  const targetInstanceId = await getTargetInstanceId(target);
  const willSetInstanceId = userCols.includes("instance_id");
  console.log("ℹ️  Target auth.instances.id =", targetInstanceId);

  // 4) Fetch total and iterate in batches
  const total = await countSourceUsers(source, env.USER_IDS);
  if (env.USER_IDS) {
    console.log(
      `ℹ️  USER_IDS filter active — ${env.USER_IDS.length} IDs specified, ${total} found in source`
    );
  }
  console.log(`ℹ️  Source users: ${total} — batch size: ${env.BATCH_SIZE}`);
  if (env.DRY_RUN) console.log("🧪 DRY_RUN = true — no writes will be made.");

  const providersToCopy: string[] = [
    ...(env.MIGRATE_GOOGLE_IDENTITY ? ["google"] : []),
    ...(env.MIGRATE_EMAIL_IDENTITY ? ["email"] : []),
  ];

  let migrated = 0;
  let skippedExisting = 0;
  let identitiesInserted = 0;
  let failed = 0;

  // Track which users were migrated vs skipped for detailed logging
  const migratedUsers: Array<{ email: string | null; id: string }> = [];
  const skippedUsers: Array<{ email: string | null; id: string }> = [];

  for (let offset = 0; offset < total; offset += env.BATCH_SIZE) {
    // 4a) Pull next page of users from source
    const users = await fetchUserBatch(
      source,
      userCols,
      env.BATCH_SIZE,
      offset,
      env.USER_IDS
    );

    for (const u of users) {
      // Decide how we detect duplicates on target
      const matchValue = env.MATCH_ON === "email" ? u.email ?? null : u.id;

      try {
        // We want an isolated transaction per user to avoid partial inserts
        await target.query("BEGIN");

        // 4b) Check if user already exists on target according to MATCH_ON
        const existing = await userExists(target, env.MATCH_ON, matchValue);

        // We'll need a concrete target user id to link identities to.
        const targetUserId = existing ? existing.id : u.id;

        if (existing) {
          // 4c) Skip user row insert but still sync identities (idempotent)
          skippedExisting++;
          skippedUsers.push({ email: u.email, id: u.id });
          console.log(`  ⏭️  Skipped (exists): ${u.email || u.id}`);
        } else {
          // Prepare per-column overrides
          const overrides: Record<string, any> = {};
          if (willSetInstanceId) {
            // Critical: `instance_id` must match target project's instance, not source.
            overrides["instance_id"] = targetInstanceId;
          }

          // Build INSERT for auth.users with column intersection + overrides
          const { sql, values } = buildInsert(
            "auth.users",
            userCols,
            u,
            overrides
          );

          if (!env.DRY_RUN) {
            await target.query(sql, values);
          }
          migrated++;
          migratedUsers.push({ email: u.email, id: u.id });
          console.log(`  ✅ Migrated: ${u.email || u.id}`);
        }

        // 4d) Migrate selected identities (google/email) if requested
        if (providersToCopy.length > 0) {
          const srcIdentities = await fetchIdentitiesForUser(
            source,
            identityCols,
            u.id,
            providersToCopy
          );

          for (const ident of srcIdentities) {
            // Ensure identity is attached to the final target user id (existing or newly inserted)
            const overrides: Record<string, any> = { user_id: targetUserId };

            // Some older rows can have NULL provider_id; synthesize a stable value to appease unique constraints
            const effectiveProviderId =
              ident.provider_id ?? `${targetUserId}-${ident.provider}`;
            overrides["provider_id"] = effectiveProviderId;

            // Avoid duplicates based on (provider, provider_id)
            const already = await identityExists(
              target,
              ident.provider,
              effectiveProviderId
            );
            if (already) continue;

            const { sql, values } = buildInsert(
              "auth.identities",
              identityCols,
              ident,
              overrides
            );
            if (!env.DRY_RUN) {
              await target.query(sql, values);
            }
            identitiesInserted++;
          }
        }

        await target.query("COMMIT");
      } catch (err: any) {
        failed++;
        await target.query("ROLLBACK");
        console.error(
          `❌ Failed migrating user id=${u.id} email=${u.email ?? "—"}: ${
            err?.message ?? err
          }`
        );
      }
    }

    console.log(
      `Progress: ${Math.min(offset + env.BATCH_SIZE, total)}/${total} | ` +
        `migrated=${migrated} skipped=${skippedExisting} identities+${identitiesInserted} failed=${failed}`
    );
  }

  console.log("\n📊 Migration Summary:");
  console.table({
    migrated,
    skippedExisting,
    identitiesInserted,
    failed,
    total,
  });

  // Detailed user lists
  if (migratedUsers.length > 0) {
    console.log("\n✅ Migrated users:");
    migratedUsers.forEach((u, i) => {
      console.log(`  ${i + 1}. ${u.email || `ID: ${u.id}`}`);
    });
  }

  if (skippedUsers.length > 0) {
    console.log("\n⏭️  Skipped users (already exist):");
    skippedUsers.forEach((u, i) => {
      console.log(`  ${i + 1}. ${u.email || `ID: ${u.id}`}`);
    });
  }

  await source.end();
  await target.end();
  console.log("\n✅ Done.");
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
