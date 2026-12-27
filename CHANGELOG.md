# Changelog

## 2.0.0

### Breaking changes

- Node.js 22 or newer is required for the CLI. The Docker application's runtime remains independent.
- Registry deploys use `--release` or a short Git commit ID. Pass `--release latest` to retain the old mutable tag. Standalone push and pull respect the full `--tag`.
- Move the legacy `default` and `commands` objects to top-level configuration. Missing referenced variables and invalid arguments fail with nonzero status. Shell expansion, command substitution and raw command fragments are unsupported.
- Use a detached container with a stable name and no automatic removal. An existing auto-remove container blocks replacement. Docker creates the candidate under a temporary name. Its final name is assigned before start.
- Use one absolute environment file. Duplicate keys, multiline inline entries and malformed file lines are rejected. Use mounted files for multiline secrets.
- Replace `database-dump --password` with `--password-stdin`. Dumps stream into private local files. Folder dumps copy the source directory contents, including hidden files.
- Temporary transfer paths changed. Standalone archive and upload commands use paths derived from a tag hash. Run `clean` after standalone transfers. Complete deployments use unique paths and clean them automatically on normal process exit.
- The supported package interface is the CLI. Internal module paths, dependencies and log format changed.

### Added

- Shared GitLab rollout template, temporary TLS context for Docker-in-Docker and a manual staging job that installs the packed CLI. The npm distribution tag is `latest`. Pin `depler@1.18.1` in jobs that still require 1.x.
- Optional Buildx registry cache with GitLab builder lifecycle, clean overrides and per-step timings. Use `--cache` or `--no-cache` to override project defaults. Only `--with-tests` requires a connected test stage and bypasses layer reuse from that stage onward. Default CLI builds still disable layer reuse.
- Deployment validation, environment file management, explicit redeploy and scoped image removal.
- Optional Docker health checks and automatic recovery on failed replacement.
- Automated CLI tests and a package allowlist. Registry passwords and database credentials use standard input.

See [migration and release checks](docs/migration.md).
