# Contributing to Supabase Auth Migration Tool

Thank you for considering contributing to this project! 🎉

## How to Contribute

### Reporting Bugs

If you find a bug, please open an issue with:

- A clear title and description
- Steps to reproduce the issue
- Expected behavior vs actual behavior
- Your environment (Node.js version, OS, etc.)
- Error messages or logs (sanitize sensitive data!)

### Suggesting Features

Feature suggestions are welcome! Please open an issue with:

- A clear description of the feature
- Why this feature would be useful
- Examples of how it would work

### Pull Requests

1. **Fork the repository** and create your branch from `main`
2. **Install dependencies**: `npm install`
3. **Make your changes**
4. **Test your changes** thoroughly with a test Supabase project
5. **Update documentation** if needed (README.md, comments, etc.)
6. **Commit with clear messages** describing what changed and why
7. **Push to your fork** and submit a pull request

### Code Style

- Use TypeScript with proper types
- Follow the existing code style
- Add comments for complex logic
- Use meaningful variable names
- Keep functions focused and small

### Testing

Before submitting a PR:

- Test with dry run mode
- Test with actual migration (on test data)
- Verify error handling
- Check that logging is clear and helpful

### Security

- Never commit credentials or `.env` files
- Be careful with database connection strings in logs
- Test security implications of changes
- Report security issues privately (see SECURITY.md if exists)

## Questions?

Feel free to open an issue with the `question` label if you need help or clarification!

## License

By contributing, you agree that your contributions will be licensed under the MIT License.
