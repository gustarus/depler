"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.repository = repository;
exports.credentials = credentials;
exports.login = login;
exports.pullRelease = pullRelease;
exports.buildArgs = buildArgs;
exports.build = build;
const node_fs_1 = require("node:fs");
const node_path_1 = require("node:path");
const node_crypto_1 = require("node:crypto");
const config_1 = require("./config");
const exec_1 = require("./exec");
function repository(config) {
    const { host, path } = config.registry;
    const repo = (0, config_1.string)(host, 'registry.host', /^[a-z0-9][a-z0-9.-]*(?::\d+)?$/) + '/' + (0, config_1.string)(path, 'registry.path');
    (0, config_1.check)(config_1.tagPattern.test(repo + ':latest'), 'Invalid registry repository');
    return repo;
}
function credentials(config) {
    const registry = config.registry;
    return {
        username: (0, config_1.string)(registry.username, 'registry.username'),
        password: (0, config_1.string)(registry.password, 'registry.password'),
        host: (0, config_1.string)(registry.host, 'registry.host', /^[a-z0-9][a-z0-9.-]*(?::\d+)?$/),
    };
}
function login(config, host) {
    const auth = credentials(config);
    (0, exec_1.run)(host, ['docker', 'login', '--username', auth.username, '--password-stdin', auth.host], {
        input: auth.password + '\n',
    });
}
// Limit the deploy token lifetime on the target to a single pull.
function pullRelease(config, tag) {
    const auth = credentials(config);
    const loginArgs = (0, exec_1.line)(['login', '--username', auth.username, '--password-stdin', auth.host]);
    (0, exec_1.run)(config.host, [
        'sh',
        '-c',
        `set -eu
umask 077
dir=$(mktemp -d)
trap 'rm -rf -- "$dir"' EXIT
docker --config "$dir" ${loginArgs}
docker --config "$dir" ${(0, exec_1.line)(['pull', tag])} </dev/null`,
    ], { input: auth.password + '\n' });
}
// BuildKit skips stages outside the target's dependency graph. Follow common
// FROM and COPY --from references before starting a deployment.
function testStages(file, target) {
    const lines = (0, node_fs_1.readFileSync)(file, 'utf8').replace(/\\\r?\n/g, ' ').split(/\r?\n/);
    const names = [];
    const tested = new Set();
    let depends = false;
    let hasRun = false;
    for (const line of lines) {
        const from = line.match(/^\s*FROM\s+(?:--platform=\S+\s+)?(\S+)(?:\s+AS\s+([\w-]+))?\s*$/i);
        if (from) {
            names.push(from[2]);
            depends = from[2] === 'tested' || tested.has(from[1]);
        }
        const current = names.at(-1);
        if (current === 'tested' && /^\s*RUN\s+/i.test(line))
            hasRun = true;
        const source = line.match(/^\s*COPY\s+(?:--\S+\s+)*?--from=(\S+)/i);
        if (source && tested.has(source[1]))
            depends = true;
        if (depends) {
            tested.add(String(names.length - 1));
            if (current)
                tested.add(current);
        }
    }
    const first = names.indexOf('tested');
    (0, config_1.check)(first >= 0, 'Missing mandatory Dockerfile stage tested');
    (0, config_1.check)(hasRun, 'The tested stage must contain a RUN instruction');
    (0, config_1.check)(target === undefined ? depends : tested.has(String(target)), 'Build target must depend on the tested stage');
    return names.slice(first);
}
function buildArgs(config, tag, context, options = {}) {
    (0, config_1.string)(context, 'build context', /^[^-].*$/);
    const image = config.image;
    const build = config.build;
    const cache = (0, config_1.object)(build.cache, 'build.cache');
    (0, config_1.check)(Object.keys(build).every((k) => k === 'cache'), 'Unknown build setting');
    (0, config_1.check)(Object.keys(cache).every((k) => ['enabled', 'storage', 'mode', 'ref', 'builder'].includes(k)), 'Unknown cache setting');
    (0, config_1.check)(cache.enabled === undefined || typeof cache.enabled === 'boolean', 'Invalid build.cache.enabled');
    (0, config_1.check)(image['no-cache'] === undefined || typeof image['no-cache'] === 'boolean', 'Invalid image.no-cache');
    for (const key of ['t', 'tag', 'push', 'output', 'o', 'load']) {
        (0, config_1.check)(!(key in image), `Depler manages image.${key}`);
    }
    const enabled = options.cache ?? cache.enabled ?? false;
    let clean = options.cache === undefined ? (image['no-cache'] ?? !enabled) : !options.cache;
    if (options.cache === true)
        delete image['no-cache'];
    if (options.withTests) {
        const file = (0, config_1.string)(image.file ?? image.f ?? (0, node_path_1.join)(context, 'Dockerfile'), 'Dockerfile');
        const fresh = testStages(file, image.target);
        // An imported downstream COPY can otherwise reuse output from an earlier test run.
        if (!clean) {
            if (fresh.includes(undefined)) {
                console.error('Using a clean build. Name all Dockerfile stages after tested to cache dependencies.');
                clean = true;
            }
            else {
                image['no-cache-filter'] = [...new Set([...(0, config_1.list)(image['no-cache-filter']), ...fresh])];
            }
        }
    }
    if (enabled)
        image.pull ??= true;
    const args = ['docker', 'build'];
    const builder = cache.builder ?? process.env.BUILDX_BUILDER;
    if (builder !== undefined && image.builder !== undefined)
        throw new Error('Conflicting builder settings');
    if (builder !== undefined || image.builder !== undefined || (enabled && !clean)) {
        args.splice(1, 0, 'buildx');
        if (builder !== undefined)
            args.push('--builder', (0, config_1.string)(builder, 'cache builder', config_1.namePattern));
        args.push('--load');
    }
    if (clean) {
        delete image['no-cache-filter'];
        delete image['cache-from'];
        delete image['cache-to'];
        image['no-cache'] = true;
    }
    else if (enabled) {
        (0, config_1.check)(!('cache-from' in image || 'cache-to' in image || 'builder' in image), 'Use build.cache alone for registry caching');
        (0, config_1.check)((cache.storage ?? 'registry') === 'registry', 'Only registry cache storage is supported');
        const mode = (0, config_1.string)(cache.mode ?? 'max', 'cache mode', /^(max|min)$/);
        const repo = process.env.GITLAB_CI === 'true' ? process.env.CI_REGISTRY_IMAGE : undefined;
        const ref = (0, config_1.string)(cache.ref ?? (repo || repository(config)) + ':buildcache', 'cache reference', config_1.tagPattern);
        (0, config_1.check)(tag !== ref, 'Build cache and release must use different tags');
        args.push('--cache-from', `type=registry,ref=${ref}`, '--cache-to', `type=registry,ref=${ref},mode=${mode},ignore-error=true`);
    }
    return [...args, '--tag', tag, ...(0, config_1.flags)(image), context];
}
function build(host, args) {
    (0, exec_1.step)('Build image', () => {
        if (args[1] !== 'buildx' || args.includes('--builder') || process.env.GITLAB_CI !== 'true') {
            (0, exec_1.run)(host, args);
            return;
        }
        const name = 'depler-' + (0, node_crypto_1.randomUUID)();
        // Buildx needs a named endpoint to inherit a Docker-in-Docker client's TLS certificates.
        const { DOCKER_HOST, DOCKER_CONTEXT, DOCKER_TLS_VERIFY, DOCKER_CERT_PATH, DOCKER_TLS } = process.env;
        const tls = !host && !DOCKER_CONTEXT && DOCKER_HOST && (DOCKER_TLS_VERIFY || DOCKER_CERT_PATH || DOCKER_TLS);
        const context = name + '-tls';
        if (tls)
            (0, exec_1.run)(host, ['docker', 'context', 'create', context]);
        let created = false;
        try {
            (0, exec_1.run)(host, ['docker', 'buildx', 'create', '--driver', 'docker-container', '--name', name, ...(tls ? [context] : [])]);
            created = true;
            (0, exec_1.run)(host, [...args.slice(0, 3), '--builder', name, ...args.slice(3)]);
        }
        finally {
            if (created)
                cleanup(['buildx', 'rm', name]);
            if (tls)
                cleanup(['context', 'rm', context]);
        }
        function cleanup(command) {
            try {
                (0, exec_1.run)(host, ['docker', ...command]);
            }
            catch {
                console.error('Could not remove temporary ' + command[0] + ' resource ' + command[2]);
            }
        }
    });
}
