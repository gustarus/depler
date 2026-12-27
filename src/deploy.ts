import { statSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { build, buildArgs, BuildOptions, credentials, login, pullRelease, repository } from './build';
import { check, Config, string, tagPattern } from './config';
import { verifyFile } from './environment';
import { execute, run, step } from './exec';
import { rollout, rolloutScript } from './rollout';

export function workspace(tag: string) {
  const id = createHash('sha256').update(tag).digest('hex');
  return '/tmp/depler-' + id;
}

export function transfer(action: string, host: string, tag: string, path: string, tmp = workspace(tag)) {
  const archive = tmp + '.tar';
  switch (action) {
    case 'upload':
      execute([
        'rsync',
        '-az',
        '--exclude=/.git',
        '--exclude=.env',
        '--exclude=.env.*',
        '--filter=dir-merge,- .gitignore',
        '--',
        resolve(path) + '/',
        host + ':' + tmp + '/',
      ]);
      break;
    case 'archive':
      execute(['docker', 'save', '-o', archive, tag]);
      break;
    case 'transfer':
      execute(['scp', archive, host + ':' + archive]);
      break;
    case 'load':
      run(host, ['docker', 'load', '-i', archive]);
      break;
    case 'clean':
      execute(['rm', '-rf', '--', tmp, archive]);
      run(host, ['rm', '-rf', '--', tmp, archive]);
      break;
    default:
      throw new Error('Invalid transfer action');
  }
}

export function deploy(config: Config, path: string, options: BuildOptions, validateOnly = false) {
  const { host, code, strategy } = config;
  check(host, 'SSH host required');
  check(statSync(path).isDirectory(), 'Expected a build directory');
  const registry = strategy === 'registry';
  if (registry) credentials(config);
  const release =
    config.release || execute(['git', '-C', path, 'rev-parse', '--short', 'HEAD'], { capture: true });
  const tag = string(`${registry ? repository(config) : code}:${release}`, 'release tag', tagPattern);
  const tmp = workspace(tag + randomUUID());
  const source = strategy === 'source';
  const args = buildArgs(config, tag, resolve(path), options);
  if (source) args[args.length - 1] = tmp;
  const body = rolloutScript(config, tag);
  verifyFile(config);
  if (validateOnly) {
    console.log(`Valid ${strategy} deployment for ${tag}`);
    return;
  }
  if (registry) {
    step('Registry login', () => login(config, ''));
    build('', args);
    step('Push image', () => run('', ['docker', 'push', tag]));
    step('Pull image', () => pullRelease(config, tag));
  } else {
    const move = (action: string) => step(action, () => transfer(action, host, tag, path, tmp));
    try {
      if (source) move('upload');
      build(source ? host : '', args);
      if (!source) {
        move('archive');
        move('transfer');
        move('load');
      }
    } finally {
      move('clean');
    }
  }
  rollout(config, body);
}
