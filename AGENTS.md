# Depler deployment conventions

Keep the shared GitLab job in [templates/gitlab-ci.yml](templates/gitlab-ci.yml). Keep the [migration guide](docs/migration.md), CLI options, examples and tests in sync. Use the same job for project integrations. Keep application-specific settings in the project's Dockerfile and depler.json. Never put production addresses or credentials in this package.

- Use one protected, serialized rollout job. Use the commit SHA as the image tag. Keep runtime secrets on the target or in protected file variables. Verify SSH host keys.
- Use `depler_rollout --cache --with-tests` for projects with tests and put tests in the named `tested` stage. Omit `--with-tests` for projects without tests. Install dependencies from locked inputs first. Copy source and test inputs afterwards. Name all later stages and make the final image depend on the tested stage. Keep tests out of separate per-push jobs unless requested.
- Opt in to registry caching per project after a cold and warm build. Keep cache tags separate from release tags. Never export private credentials or local configuration. Skip registry caching for images that only inherit a base. Use `--no-cache` for clean builds.
- Run `npm ci`, `npm test` and `npm pack --dry-run`. Run `npm run test:docker` on an isolated Docker host for build or rollout changes. Check the packed CLI in a clean directory. Keep generated `dist` synchronized.
- Document breaking changes before releasing. Publish, push or trigger a deployment only on explicit request.
