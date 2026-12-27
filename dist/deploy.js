"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.workspace = workspace;
exports.transfer = transfer;
exports.deploy = deploy;
const node_fs_1 = require("node:fs");
const node_crypto_1 = require("node:crypto");
const node_path_1 = require("node:path");
const build_1 = require("./build");
const config_1 = require("./config");
const environment_1 = require("./environment");
const exec_1 = require("./exec");
const rollout_1 = require("./rollout");
function workspace(tag) {
    const id = (0, node_crypto_1.createHash)('sha256').update(tag).digest('hex');
    return '/tmp/depler-' + id;
}
function transfer(action, host, tag, path, tmp = workspace(tag)) {
    const archive = tmp + '.tar';
    switch (action) {
        case 'upload':
            (0, exec_1.execute)([
                'rsync',
                '-az',
                '--exclude=/.git',
                '--exclude=.env',
                '--exclude=.env.*',
                '--filter=dir-merge,- .gitignore',
                '--',
                (0, node_path_1.resolve)(path) + '/',
                host + ':' + tmp + '/',
            ]);
            break;
        case 'archive':
            (0, exec_1.execute)(['docker', 'save', '-o', archive, tag]);
            break;
        case 'transfer':
            (0, exec_1.execute)(['scp', archive, host + ':' + archive]);
            break;
        case 'load':
            (0, exec_1.run)(host, ['docker', 'load', '-i', archive]);
            break;
        case 'clean':
            (0, exec_1.execute)(['rm', '-rf', '--', tmp, archive]);
            (0, exec_1.run)(host, ['rm', '-rf', '--', tmp, archive]);
            break;
        default:
            throw new Error('Invalid transfer action');
    }
}
function deploy(config, path, options, validateOnly = false) {
    const { host, code, strategy } = config;
    (0, config_1.check)(host, 'SSH host required');
    (0, config_1.check)((0, node_fs_1.statSync)(path).isDirectory(), 'Expected a build directory');
    const registry = strategy === 'registry';
    if (registry)
        (0, build_1.credentials)(config);
    const release = config.release || (0, exec_1.execute)(['git', '-C', path, 'rev-parse', '--short', 'HEAD'], { capture: true });
    const tag = (0, config_1.string)(`${registry ? (0, build_1.repository)(config) : code}:${release}`, 'release tag', config_1.tagPattern);
    const tmp = workspace(tag + (0, node_crypto_1.randomUUID)());
    const source = strategy === 'source';
    const args = (0, build_1.buildArgs)(config, tag, (0, node_path_1.resolve)(path), options);
    if (source)
        args[args.length - 1] = tmp;
    const body = (0, rollout_1.rolloutScript)(config, tag);
    (0, environment_1.verifyFile)(config);
    if (validateOnly) {
        console.log(`Valid ${strategy} deployment for ${tag}`);
        return;
    }
    if (registry) {
        (0, exec_1.step)('Registry login', () => (0, build_1.login)(config, ''));
        (0, build_1.build)('', args);
        (0, exec_1.step)('Push image', () => (0, exec_1.run)('', ['docker', 'push', tag]));
        (0, exec_1.step)('Pull image', () => (0, build_1.pullRelease)(config, tag));
    }
    else {
        const move = (action) => (0, exec_1.step)(action, () => transfer(action, host, tag, path, tmp));
        try {
            if (source)
                move('upload');
            (0, build_1.build)(source ? host : '', args);
            if (!source) {
                move('archive');
                move('transfer');
                move('load');
            }
        }
        finally {
            move('clean');
        }
    }
    (0, rollout_1.rollout)(config, body);
}
