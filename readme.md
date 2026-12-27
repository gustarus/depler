# Depler

Deploy a Docker container to one Linux host over SSH. Build on the target, transfer an image archive, or use a registry. Read the [migration guide](docs/migration.md) before upgrading from 1.18.1.

## Try the local checkout

Use Node.js 22 or later, npm, an SSH client with a verified host key, and Docker on the target. Install Docker on the build machine for `image` and `registry`. The `source` strategy needs rsync on both machines. The target needs a POSIX shell, awk and mktemp.

```sh
npm ci
npm test
node dist/index.js --help
npm pack
```

For an integration check run `npm run test:docker` on a disposable Docker host. It starts a private registry without host ports, two builders and a temporary application container. It exercises dependency reuse, a changed lockfile, a failing test, a clean rebuild and health recovery. Docker needs access to the Registry, BuildKit and Alpine images.

Install the resulting tarball into a separate test directory with `npm install /path/to/depler-2.0.0.tgz` and use `npx --no-install depler`. The examples below assume the CLI is on PATH.

## Deploy an application

Save the following as `depler.json`. The example uses GitLab CI credentials and a runtime file on the deployment host. Enable the health check only for an image with a Docker `HEALTHCHECK`.

```json
{
  "registry": {
    "host": "$CI_REGISTRY",
    "path": "$CI_PROJECT_PATH",
    "username": "$CI_REGISTRY_USER",
    "password": "$CI_REGISTRY_PASSWORD"
  },
  "environment": {
    "file": "/data/api/runtime.env",
    "required": ["DATABASE_URL"]
  },
  "container": {
    "publish": "127.0.0.1:8080:8080",
    "network": ["backend", "metrics"],
    "env": ["NODE_ENV=production"]
  },
  "health": { "enabled": true, "timeout": 120, "interval": 3 }
}
```

Provision the runtime file once from a trusted machine. Keep the input outside the build context.

```sh
depler env sync --host deploy@example.org --config depler.json --from /secure/api.env
```

Run the following from the checked-out project in CI. Use `--config` explicitly. With no file Depler uses its built-in defaults.

```sh
depler validate --code api --host deploy@example.org --as registry --config depler.json --release "$CI_COMMIT_SHA" .
depler deploy --code api --host deploy@example.org --as registry --config depler.json --release "$CI_COMMIT_SHA" .
```

`validate` resolves the build context, image reference, Docker options and runtime configuration. It reads a configured environment file on the target. It does not build, contact the registry or start containers. Docker still validates its own flags, image, ports and permissions at execution time. `deploy` runs these checks automatically and logs step durations.

| Strategy | Delivery |
| --- | --- |
| `--as registry` | Log in locally, build, push the release tag and pull it with a temporary Docker config on the target. |
| `--as image` | Build locally and use Docker save, scp and Docker load. |
| `--as source` | Upload with rsync and build on the target. Exclude secrets from the source directory. The transfer excludes the root `.git`, `.env` and `.env.*` files and applies directory `.gitignore` filters. |

For a private registry outside the registry strategy, provision access on the build machine yourself. Local `docker login` updates the caller's Docker configuration. Prefer an isolated runner. Depler sends registry passwords on stdin.

See the [GitLab staging check](docs/migration.md#gitlab-staging-check) for a complete rehearsal with an unpublished package.

## GitLab build cache

For new pipelines use the [shared GitLab job](templates/gitlab-ci.yml) and [setup instructions](docs/migration.md#shared-gitlab-job). The shared job uses `depler_rollout --cache`. Projects with tests set their script to `depler_rollout --cache --with-tests`. These pass the same flags to `depler deploy`. For example, to build locally with a configured registry and builder, use

```sh
depler build --tag api:v1 --config depler.json --cache --with-tests .
```

The commands `build`, `deploy` and `validate` share these options. Validation checks the configuration and Dockerfile without building or running tests.

- `--cache` imports and exports Buildx registry cache. `--no-cache` bypasses reads and exports. Without a flag the CLI uses the project configuration, defaulting to a clean build.
- `--with-tests` requires a local Dockerfile with a `tested` stage containing a `RUN` instruction. Connect it to the selected target through `FROM` or `COPY --from`. Depler checks these common references and bypasses cache from that stage onward. Name each later stage (for example `AS runtime`) to keep dependency caching. An unnamed later stage causes a clean build.
- Without `--with-tests` there is no test stage requirement. Docker still executes instructions required by the target. Depler does not inject a test command or remove steps from your Dockerfile.

To enable caching in one project, use this optional section.

```json
{
  "build": {
    "cache": {
      "enabled": true,
      "storage": "registry",
      "mode": "max",
      "ref": "${CI_REGISTRY_IMAGE}:buildcache"
    }
  }
}
```

- An explicit cache flag overrides `build.cache.enabled` and `image.no-cache`. `image.no-cache: false` by itself enables ordinary Docker layer reuse.
- The cache defaults to `CI_REGISTRY_IMAGE:buildcache` in GitLab or `registry.host/registry.path:buildcache` elsewhere. Use different tags for the cache and the application. Isolate write access by project and trust level. Serialize writers to the same cache tag.
- In GitLab, Depler creates a temporary `docker-container` builder and removes it after the attempt. For Docker-in-Docker over TLS, it creates a temporary Docker context using the runner's client certificates and removes it after the builder. Set `build.cache.builder` or `BUILDX_BUILDER` to reuse an existing builder. Outside GitLab, the selected builder must support registry export.
- Cached builds use `--load` and default to `--pull`. Use one target platform. Cache export uses `ignore-error=true`. An unavailable builder or a build failure still fails deployment.
- `min` stores only layers used in the final image. The default `max` includes intermediate layers. Budget registry storage and transfer accordingly. Apply retention at the registry. Depler never runs a global prune.
- Use `image.no-cache-filter` only with a matching named Dockerfile stage. Keep the tested stage in the final image dependency chain. Copy the lockfile and install inputs before copying application code. A cached `RUN` can skip tests or package updates. Rebuild cleanly when external inputs change.

See Docker's [registry cache](https://docs.docker.com/build/cache/backends/registry/), [invalidation rules](https://docs.docker.com/build/cache/invalidation/) and [build secrets](https://docs.docker.com/build/building/secrets/). Keep credentials out of build arguments and copied files. Use BuildKit secret mounts for build-only credentials.

## Runtime environment

`environment.file` and `container.env-file` refer to one absolute path on the Docker CLI host. If both are given they must match. With no `--host` or configured host, the env commands operate locally.

```sh
depler env list --host deploy@example.org --config depler.json
depler env validate --host deploy@example.org --config depler.json
depler env set API_TOKEN --host deploy@example.org --config depler.json < /secure/token
depler env unset OLD_TOKEN --host deploy@example.org --config depler.json
depler env sync --host deploy@example.org --config depler.json < /secure/api.env
```

`list` prints names only. `set` reads one value from stdin. `sync` replaces the whole file after validation. Use one `KEY=value` per line with shell-style key names, no duplicate keys or multiline values. Blank lines and comments are allowed. Quotes in the file are literal. A required key must have a nonempty value. Individual edits may temporarily omit a required key. `sync`, `validate` and rollout enforce the complete list.

Writes use a lock directory and an atomic rename with mode 0600. Use a private parent directory owned by the deployment user. Replacing the file changes its ownership to the writer. A failed or interrupted host can leave a `.lock` directory. Confirm there is no writer before removing it.

Keep ordinary settings in `container.env`. They take precedence over file values. Inline entries travel through stdin into a temporary file on the target. Docker administrators can still inspect the environment. Config files are trusted input. Use `${NAME}` placeholders for local environment variables, `$$` for a literal dollar sign, and `$NAME` only in registry settings. Missing variables in a consumed section fail the command. An explicitly empty value stays empty.

## Restart and recovery

```sh
depler redeploy --code api --host deploy@example.org --tag registry.example.org/team/api:v42 --config depler.json
```

`redeploy` is an alias for `run`. It reuses the given tag without building. Supply `--pull` to refresh the image with existing target credentials. Docker may pull a missing image when creating a container.

Depler creates a candidate before stopping the old container. It locks replacement by container name, renames the old container, starts the candidate and attaches additional networks. With health checks off, it verifies the running state once. With checks on it waits for `healthy` and fails on `unhealthy`, exit or timeout. Timeout and polling interval are in seconds, defaulting to 60 and 2. Docker command duration can extend the wait.

A failed replacement attempts to remove the candidate and restore the old name and running state. A successful replacement removes the old container. Expect downtime. Recovery does not undo volume writes, schema migrations, file edits or image pushes. After a host failure check Docker state and `/tmp/depler-<code>.lock` before retrying.

## Other commands

Use `depler <command> --help` for flags. `image` and `container` accept Docker flags without leading dashes. Arrays repeat flags, true emits a switch and false omits it. Use a string for an option that requires the literal value `false`.

| Commands | Purpose |
| --- | --- |
| `build`, `login`, `push`, `pull` | Build a tag, authenticate or transfer an exact tag. |
| `archive`, `transfer`, `load`, `upload`, `clean` | Manage temporary files for a tag. Use `clean --image` only to remove that specific target image tag. |
| `folder-dump`, `database-dump` | Copy a directory with rsync or stream a MySQL dump. Use `--password-stdin` for MySQL. |
| `publish`, `ssl` | Install the bundled nginx template or request a certificate with Certbot. Configure `public.name`, `proxy` and `certbot.email`. Optional basic auth uses `access.restrict` and `access.credentials` containing htpasswd hashes. Ensure nginx can read the credentials file. |

See the [changelog](CHANGELOG.md) and [upgrade checklist](docs/migration.md).
