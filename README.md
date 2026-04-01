# Supabase Auth Migration Tool

> Migrate authentication users (with passwords and OAuth identities) between Supabase projects using direct database access.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://opensource.org/licenses/MIT)

## 🎯 Why This Tool?

When migrating users between Supabase projects, you'll quickly discover that **password hashes are not accessible via the Supabase Admin API**. This tool solves that problem by:

- ✅ **Preserving encrypted passwords** - Users can log in immediately after migration
- ✅ **Migrating OAuth identities** - Google, GitHub, and other provider connections stay intact
- ✅ **Handling metadata** - User metadata, app metadata, and timestamps are preserved
- ✅ **Safe and idempotent** - Run multiple times without creating duplicates
- ✅ **Real-time progress** - See exactly which users are migrated vs skipped

## 🚀 Quick Start

### Prerequisites

- Node.js 18 or higher
- Direct database access to both Supabase projects
- Database connection strings (Session mode)

### Installation

```bash
# Clone the repository
git clone https://github.com/YOUR_USERNAME/supabase-auth-migration.git
cd supabase-auth-migration

# Install dependencies
npm install
```

### Configuration

Create a `.env` file in the project root:

```env
# Source database (the one you're copying FROM)
# Get from: Supabase Dashboard → Settings → Database → Connection string → "Session mode"
SOURCE_DB_URL=postgresql://postgres.PROJECT_REF:PASSWORD@aws-0-REGION.pooler.supabase.com:6543/postgres

# Target database (the one you're copying TO)
TARGET_DB_URL=postgresql://postgres.PROJECT_REF:PASSWORD@aws-0-REGION.pooler.supabase.com:6543/postgres

# Optional configuration
BATCH_SIZE=100
MATCH_ON=email
MIGRATE_GOOGLE_IDENTITY=true
MIGRATE_EMAIL_IDENTITY=true
DRY_RUN=true
# USER_IDS=uuid-1,uuid-2,uuid-3
```

### Getting Your Connection Strings

1. Go to your Supabase project dashboard
2. Navigate to **Settings** → **Database**
3. Scroll to **Connection string**
4. Select **"Session Pooler"**
5. Copy the entire connection string and change the port to 6543
6. Replace `[YOUR-PASSWORD]` with your actual database password

⚠️ **Important:** Use **Session mode** (port 6543), not Transaction mode (port 5432)

### Usage

#### 1. Test with Dry Run (Recommended)

```bash
npm run migrate
```

This will show you exactly what would be migrated without making any changes.

#### 2. Run the Actual Migration

Update your `.env` file:

```env
DRY_RUN=false
```

Then run:

```bash
npm run migrate
```

## 📊 What Gets Migrated

| Data Type                    | Included | Notes                        |
| ---------------------------- | -------- | ---------------------------- |
| ✅ Email/password accounts   | Yes      | Password hashes preserved    |
| ✅ OAuth identities          | Yes      | Google, GitHub, etc.         |
| ✅ User metadata             | Yes      | Custom user data             |
| ✅ App metadata              | Yes      | Roles, provider info         |
| ✅ Email confirmation status | Yes      |                              |
| ✅ Phone numbers             | Yes      | If configured                |
| ✅ Account timestamps        | Yes      | created_at, updated_at, etc. |
| ✅ Last sign-in time         | Yes      |                              |
| ✅ Banned status             | Yes      | If applicable                |

## 🛡️ Safety Features

- **Dry Run Mode** - Test before making changes
- **Duplicate Detection** - Skips users that already exist (by email or ID)
- **Transaction-based** - Each user migrates atomically
- **Progress Logging** - Real-time feedback on what's happening
- **Idempotent** - Safe to run multiple times
- **Column Introspection** - Adapts to minor schema differences between projects

## ⚙️ Configuration Options

| Variable                  | Default    | Description                        |
| ------------------------- | ---------- | ---------------------------------- |
| `SOURCE_DB_URL`           | _required_ | Source database connection string  |
| `TARGET_DB_URL`           | _required_ | Target database connection string  |
| `BATCH_SIZE`              | `100`      | Number of users to fetch per batch |
| `MATCH_ON`                | `email`    | Match users by `email` or `id`     |
| `MIGRATE_GOOGLE_IDENTITY` | `true`     | Migrate Google OAuth identities    |
| `MIGRATE_EMAIL_IDENTITY`  | `true`     | Migrate email identities           |
| `DRY_RUN`                 | `false`    | If `true`, no changes are written  |
| `USER_IDS`                | _(all)_    | Comma-separated user IDs to migrate (omit to migrate all users) |

## 📝 Example Output

```bash
✅ Connected to source & target.
ℹ️  Target auth.instances.id = 00000000-0000-0000-0000-000000000000
ℹ️  Source users: 37 — batch size: 100
🧪 DRY_RUN = true — no writes will be made.
  ✅ Migrated: user1@example.com
  ✅ Migrated: user2@example.com
  ⏭️  Skipped (exists): user3@example.com
Progress: 37/37 | migrated=28 skipped=9 identities+32 failed=0

📊 Migration Summary:
┌────────────────────┬────────┐
│ (index)            │ Values │
├────────────────────┼────────┤
│ migrated           │ 28     │
│ skippedExisting    │ 9      │
│ identitiesInserted │ 32     │
│ failed             │ 0      │
│ total              │ 37     │
└────────────────────┴────────┘

✅ Migrated users:
  1. user1@example.com
  2. user2@example.com
  ...

⏭️  Skipped users (already exist):
  1. user3@example.com
  ...

✅ Done.
```

## 🔧 Troubleshooting

### "ENOTFOUND" DNS Error

**Problem:** The hostname cannot be resolved.

**Solution:** Make sure you're using the **pooler** connection string with Session mode:

```
postgresql://postgres.PROJECT_REF:PASSWORD@aws-0-REGION.pooler.supabase.com:6543/postgres
```

NOT the old direct connection format:

```
postgresql://postgres:PASSWORD@db.PROJECT_REF.supabase.co:5432/postgres  ❌
```

### "SASL: SCRAM-SERVER-FINAL-MESSAGE" Error

**Problem:** Wrong connection mode.

**Solution:** Use **Session mode** (port 6543), not Transaction mode (port 5432).

### "Connection refused" Error

**Possible causes:**

- Incorrect password
- Project is paused (free tier projects auto-pause after inactivity)
- IP restrictions on your Supabase project

**Solution:**

1. Verify your password is correct
2. Check if your project is active in the dashboard
3. Check network settings in Supabase

### "Target auth.instances is empty" Error

**Problem:** The target database's `auth.instances` table has no rows. This is common with fresh Supabase projects.

**Solution:** Run this SQL on your **target** database (e.g., via the Supabase SQL Editor):

```sql
INSERT INTO auth.instances (id, uuid, created_at, updated_at)
VALUES (
  '00000000-0000-0000-0000-000000000000',
  '00000000-0000-0000-0000-000000000000',
  now(),
  now()
)
ON CONFLICT DO NOTHING;
```

### Users Can't Log In After Migration

**Check:**

1. Verify `encrypted_password` was migrated (check migration logs)
2. For OAuth users, ensure identities were migrated
3. Confirm email confirmation status matches

## 🔒 Security

⚠️ **Important Security Notes:**

1. **Never commit your `.env` file** - It contains sensitive credentials
2. **Use service role keys carefully** - They have full database access
3. **Test with dry run first** - Verify what will be migrated
4. **Backup your databases** - Always have a backup before migrating
5. **Rotate credentials after migration** - Consider rotating database passwords

This repository includes `.env` in `.gitignore` by default.

## 📖 How It Works

1. **Connects** to source and target databases using PostgreSQL client
2. **Discovers** column schemas on both sides (robust to minor differences)
3. **Fetches** users from source in batches
4. **Checks** if each user already exists in target (by email or ID)
5. **Inserts** new users into target with `ON CONFLICT DO NOTHING`
6. **Copies** OAuth identities for each user
7. **Commits** each user in a transaction (isolated failures)
8. **Logs** detailed progress and results

## 🤝 Contributing

Contributions are welcome! Please feel free to submit a Pull Request.

## 📄 License

MIT License - see [LICENSE](LICENSE) file for details.

## 🙏 Acknowledgments

Built to solve a common pain point when migrating between Supabase projects. Special thanks to the Supabase team for their excellent platform.
