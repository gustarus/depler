import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { check, Config, flags, list, namePattern, object, string, tagPattern } from './config';
import { line, run, step } from './exec';

export function repository(config: Config) {
  const { host, path } = config.registry;
  const repo =
    string(host, 'registry.host', /^[a-z0-9][a-z0-9.-]*(?::\d+)?$/) + '/' + string(path, 'registry.path');
  check(tagPattern.test(repo + ':latest'), 'Invalid registry repository');
  return repo;
}

export function credentials(config: Config) {
  const registry = config.registry;
  return {
    username: string(registry.username, 'registry.username'),
    password: string(registry.password, 'registry.password'),
    host: string(registry.host, 'registry.host', /^[a-z0-9][a-z0-9.-]*(?::\d+)?$/),
  };
}

export function login(config: Config, host: string) {
  const auth = credentials(config);
  run(host, ['docker', 'login', '--username', auth.username, '--password-stdin', auth.host], {
    input: auth.password + '\n',
  });
}

// Limit the deploy token lifetime on the target to a single pull.
export function pullRelease(config: Config, tag: string) {
  const auth = credentials(config);
  const loginArgs = line(['login', '--username', auth.username, '--password-stdin', auth.host]);
  run(
    config.host,
    [
      'sh',
      '-c',
      `set -eu
umask 077
dir=$(mktemp -d)
trap 'rm -rf -- "$dir"' EXIT
docker --config "$dir" ${loginArgs}
docker --config "$dir" ${line(['pull', tag])} </dev/null`,
    ],
    { input: auth.password + '\n' }
  );
}

// BuildKit skips stages outside the target's dependency graph. Follow common
// FROM and COPY --from references before starting a deployment.
function testStages(file: string, target: unknown) {
  const lines = readFileSync(file, 'utf8').replace(/\\\r?\n/g, ' ').split(/\r?\n/);
  const names: (string | undefined)[] = [];
  const tested = new Set<string>();
  let depends = false;
  let hasRun = false;
  for (const line of lines) {
    const from = line.match(/^\s*FROM\s+(?:--platform=\S+\s+)?(\S+)(?:\s+AS\s+([\w-]+))?\s*$/i);
    if (from) {
      names.push(from[2]);
      depends = from[2] === 'tested' || tested.has(from[1]);
    }
    const current = names.at(-1);
    if (current === 'tested' && /^\s*RUN\s+/i.test(line)) hasRun = true;
    const source = line.match(/^\s*COPY\s+(?:--\S+\s+)*?--from=(\S+)/i);
    if (source && tested.has(source[1])) depends = true;
    if (depends) {
      tested.add(String(names.length - 1));
      if (current) tested.add(current);
    }
  }
  const first = names.indexOf('tested');
  check(first >= 0, 'Missing mandatory Dockerfile stage tested');
  check(hasRun, 'The tested stage must contain a RUN instruction');
  check(target === undefined ? depends : tested.has(String(target)), 'Build target must depend on the tested stage');
  return names.slice(first);
}

export type BuildOptions = { cache?: boolean; withTests?: boolean };

export function buildArgs(config: Config, tag: string, context: string, options: BuildOptions = {}) {
  string(context, 'build context', /^[^-].*$/);
  const image = config.image;
  const build = config.build;
  const cache = object(build.cache, 'build.cache');
  check(
    Object.keys(build).every((k) => k === 'cache'),
    'Unknown build setting'
  );
  check(
    Object.keys(cache).every((k) => ['enabled', 'storage', 'mode', 'ref', 'builder'].includes(k)),
    'Unknown cache setting'
  );
  check(cache.enabled === undefined || typeof cache.enabled === 'boolean', 'Invalid build.cache.enabled');
  check(image['no-cache'] === undefined || typeof image['no-cache'] === 'boolean', 'Invalid image.no-cache');
  for (const key of ['t', 'tag', 'push', 'output', 'o', 'load']) {
    check(!(key in image), `Depler manages image.${key}`);
  }
  const enabled = options.cache ?? cache.enabled ?? false;
  let clean = options.cache === undefined ? (image['no-cache'] ?? !enabled) : !options.cache;
  if (options.cache === true) delete image['no-cache'];
  if (options.withTests) {
    const file = string(image.file ?? image.f ?? join(context, 'Dockerfile'), 'Dockerfile');
    const fresh = testStages(file, image.target);
    // An imported downstream COPY can otherwise reuse output from an earlier test run.
    if (!clean) {
      if (fresh.includes(undefined)) {
        console.error('Using a clean build. Name all Dockerfile stages after tested to cache dependencies.');
        clean = true;
      } else {
        image['no-cache-filter'] = [...new Set([...list(image['no-cache-filter']), ...fresh])];
      }
    }
  }
  if (enabled) image.pull ??= true;
  const args = ['docker', 'build'];
  const builder = cache.builder ?? process.env.BUILDX_BUILDER;
  if (builder !== undefined && image.builder !== undefined) throw new Error('Conflicting builder settings');
  if (builder !== undefined || image.builder !== undefined || (enabled && !clean)) {
    args.splice(1, 0, 'buildx');
    if (builder !== undefined) args.push('--builder', string(builder, 'cache builder', namePattern));
    args.push('--load');
  }
  if (clean) {
    delete image['no-cache-filter'];
    delete image['cache-from'];
    delete image['cache-to'];
    image['no-cache'] = true;
  } else if (enabled) {
    check(
      !('cache-from' in image || 'cache-to' in image || 'builder' in image),
      'Use build.cache alone for registry caching'
    );
    check((cache.storage ?? 'registry') === 'registry', 'Only registry cache storage is supported');
    const mode = string(cache.mode ?? 'max', 'cache mode', /^(max|min)$/);
    const repo = process.env.GITLAB_CI === 'true' ? process.env.CI_REGISTRY_IMAGE : undefined;
    const ref = string(cache.ref ?? (repo || repository(config)) + ':buildcache', 'cache reference', tagPattern);
    check(tag !== ref, 'Build cache and release must use different tags');
    args.push(
      '--cache-from',
      `type=registry,ref=${ref}`,
      '--cache-to',
      `type=registry,ref=${ref},mode=${mode},ignore-error=true`
    );
  }
  return [...args, '--tag', tag, ...flags(image), context];
}

export function build(host: string, args: string[]) {
  step('Build image', () => {
    if (args[1] !== 'buildx' || args.includes('--builder') || process.env.GITLAB_CI !== 'true') {
      run(host, args);
      return;
    }
    const name = 'depler-' + randomUUID();
    // Buildx needs a named endpoint to inherit a Docker-in-Docker client's TLS certificates.
    const { DOCKER_HOST, DOCKER_CONTEXT, DOCKER_TLS_VERIFY, DOCKER_CERT_PATH, DOCKER_TLS } = process.env;
    const tls = !host && !DOCKER_CONTEXT && DOCKER_HOST && (DOCKER_TLS_VERIFY || DOCKER_CERT_PATH || DOCKER_TLS);
    const context = name + '-tls';
    if (tls) run(host, ['docker', 'context', 'create', context]);
    let created = false;
    try {
      run(host, ['docker', 'buildx', 'create', '--driver', 'docker-container', '--name', name, ...(tls ? [context] : [])]);
      created = true;
      run(host, [...args.slice(0, 3), '--builder', name, ...args.slice(3)]);
    } finally {
      if (created) cleanup(['buildx', 'rm', name]);
      if (tls) cleanup(['context', 'rm', context]);
    }

    function cleanup(command: string[]) {
      try {
        run(host, ['docker', ...command]);
      } catch {
        console.error('Could not remove temporary ' + command[0] + ' resource ' + command[2]);
      }
    }
  });
}
