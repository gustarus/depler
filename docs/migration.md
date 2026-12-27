# Upgrade from 1.18.1

## Before changing a pipeline

1. Pin existing jobs to `depler@1.18.1` until each project has completed migration. An unversioned global install can pick up a new major release.
2. Check `node --version` inside the job. Upgrade the runner image if it provides Node.js below 22. Check `docker buildx version` and registry access before opting into caching.
3. Flatten legacy configuration. Keep existing `registry`, `image` and `container` sections. Use explicit empty variables for optional settings or move them to a private server file. Review [breaking changes](../CHANGELOG.md).
4. Choose the release tag explicitly. Update monitoring and rollback scripts that assume `latest`. Retain the previous image tag for recovery.
5. On a staging target run `validate`, one cold deploy and one cached deploy. Check build output for actual layer reuse and mandatory test execution. Verify the running image, network aliases, mounted volumes and readiness. Exercise an intentionally failing health check on a disposable container.
6. If the pipeline builds with its own `docker build` command and calls only `depler run`, cache configuration belongs to that build. Upgrading the CLI alone cannot change it.

## Shared GitLab job

Use the [shared job](../templates/gitlab-ci.yml) from a pinned, reviewed release. Include it from a GitLab mirror with a commit SHA, or vendor the template at `ci/depler.yml` and update it from the same package version during upgrades. The CLI and template should be upgraded together. Set `DEPLER_VERSION` to an exact **published** 2.x version. Keep production on its current job until that version exists.

```yaml
include:
  - local: /ci/depler.yml

rollout:production:
  extends: .depler-rollout
  script:
    - depler_rollout --cache --with-tests
```

The standard job expects a protected default branch, a dedicated Docker-in-Docker runner with shared TLS certificates, GitLab Container Registry and the project configuration in the [readme](../readme.md). Provide protected variables `DEPLOY_APP`, `DEPLOY_USER`, `DEPLOY_HOST`, `DEPLER_VERSION` and file variables `SSH_PRIVATE_KEY` and `SSH_KNOWN_HOSTS`. Use a key with a final newline and independently verified host fingerprints.

Projects without tests can omit the entire `script` override to inherit `depler_rollout --cache`. For projects with tests, keep `--with-tests` as shown. Place mandatory tests in a stage named `tested`. Name every following stage, including the final runtime. Depler bypasses the cache from the test stage onward so a cached copy cannot restore old output. An unnamed later stage triggers a clean build. The final image must consume its output. Check that relationship during review. A Node.js project could use this structure.

```dockerfile
FROM node:22-bookworm-slim AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM dependencies AS tested
COPY . .
RUN npm test && npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim AS runtime
WORKDIR /app
COPY --from=tested /app/build ./build
COPY --from=tested /app/node_modules ./node_modules
USER node
CMD ["node", "build/index.js"]
```

Exclude .git, .env files, local build output and node_modules via .dockerignore. Add inputs required by postinstall before `npm ci`. Adapt the commands to the application. For a base-only Dockerfile use `depler_rollout --no-cache` and `image.pull` to true. Projects with independent smoke checks, digest pinning or readiness checks should retain those safeguards when integrating the CLI.

Use `--no-cache` in place of `--cache` to investigate cache issues. Revert to the pinned 1.x job and its matching configuration if the CLI migration fails. Recreate a prior application release by exact tag when needed. Check database compatibility first.

## Local package checks

```sh
npm ci
npm test
npm pack --dry-run
npm pack
```

Inspect the file list for the executable entry point, compiled modules, defaults, nginx template and documentation. Install the tarball in a clean temporary directory and verify `depler --version`, `depler --help` and a sample `validate`. Run a staging deployment with a dedicated test registry before publishing. Keep package.json, package-lock.json and the changelog on the same release version. A prerelease should use a separate npm distribution tag. Publishing is a separate manual operation.

## GitLab staging check

Use a disposable private GitLab project with the Depler source checkout. Set its CI configuration path to `tests/staging/gitlab-ci.yml`. Use a protected default branch and a dedicated Docker executor with privileged Docker-in-Docker and shared `/certs/client`. Enable the project registry. Set protected variables `STAGING_HOST` and `STAGING_USER` plus protected file variables `STAGING_KEY` and `STAGING_KNOWN_HOSTS`. Use a disposable SSH host with Docker access. The fixture reserves the container and network `depler-staging`, a second network `depler-metrics` and a volume `depler-staging-data`.

1. Run the manual `verify:staging` job. It checks Node.js, runs the package tests during packing, prints the archive SHA-256, installs that archive and runs the shared rollout script. Check the deployed commit tag, health, network and mount. A missing cache on the first run is expected. Check that the cache export succeeds.
2. Repeat on a new commit with identical fixture inputs. The first UUID in the job output (dependency) must stay the same. The second (test) must change. Cache export is best effort, so a green job alone does not prove reuse.
3. In the disposable project change `tests/staging/check` to `fail`. Verify failure before push. Restore it to `pass`, change `tests/staging/readiness` to `broken` and check that the previous healthy container is restored. Restore `ready` and run the unchanged release sources once more.
4. Remove the disposable resources after verification. Publish only the verified archive with the approved distribution tag. For 2.0.0 use `latest`. Check the published integrity and version before starting rollouts.
