#!/usr/bin/env node
import { Command } from 'commander';
import { build, buildArgs, login } from './build';
import { load, Options } from './config';
import { deploy, transfer } from './deploy';
import { environment } from './environment';
import { run, step } from './exec';
import { rollout, rolloutScript } from './rollout';
import { databaseDump, folderDump, publish } from './services';

const cli = new Command('depler')
  .version(require('../package.json').version)
  .description('Build and deploy Docker containers over SSH');

function command(name: string, description: string, host: 'required' | 'optional' | 'local' = 'required') {
  const cmd = cli.command(name).description(description).option('--config <file>', 'JSON configuration file');
  if (host === 'required') cmd.requiredOption('--host <user@host>', 'SSH target');
  if (host === 'optional') cmd.option('--host <user@host>', 'SSH target (local by default)');
  return cmd;
}

function tagged(cmd: Command) {
  return cmd.requiredOption('--tag <image:tag>', 'Exact image reference');
}

function buildOptions(cmd: Command) {
  return cmd
    .option('--cache', 'Import and export registry cache')
    .option('--no-cache', 'Skip cache reads and exports')
    .option('--with-tests', 'Require the tested Dockerfile stage and bypass cache from that stage onward');
}

for (const name of ['deploy', 'validate']) {
  const cmd = command(
    name,
    name === 'deploy' ? 'Build, deliver and replace a container' : 'Check deployment settings and environment file'
  );
  buildOptions(cmd)
    .argument('<path>')
    .requiredOption('--code <name>', 'Container name')
    .requiredOption('--as <strategy>', 'image, source or registry')
    .option('--release <tag>', 'Release tag (defaults to the short Git commit)')
    .action((path, opts) => step(name, () => deploy(load(opts), path, opts, name === 'validate')));
}

buildOptions(tagged(command('build', 'Build a Docker image', 'optional')))
  .argument('<path>')
  .action((path, opts) => {
    const config = load(opts);
    build(config.host, buildArgs(config, config.tag, path, opts));
  });

tagged(command('run', 'Replace a container from an image').alias('redeploy'))
  .requiredOption('--code <name>', 'Container name')
  .option('--pull', 'Pull the tag with existing credentials before replacement')
  .action((opts) => {
    const config = load(opts);
    const body = rolloutScript(config, config.tag);
    if (opts.pull) run(config.host, ['docker', 'pull', config.tag]);
    rollout(config, body);
  });

command('env', 'Manage the runtime environment file', 'optional')
  .argument('<action>', 'list, validate, set, unset or sync')
  .argument('[key]')
  .option('--from <path>', 'Read sync input from a local file')
  .action((action, key, opts) => environment(load(opts), action, key, opts.from));

command('login', 'Log in to the configured registry', 'optional').action((opts) => {
  const config = load(opts);
  login(config, config.host);
});

for (const action of ['push', 'pull']) {
  tagged(
    command(
      action,
      action === 'push' ? 'Push a local image' : 'Pull an image on the target',
      action === 'push' ? 'local' : 'required'
    )
  ).action((opts) => runImageAction(action, opts));
}

function runImageAction(action: string, opts: Options) {
  const config = load(opts);
  run(action === 'push' ? '' : config.host, ['docker', action, config.tag]);
}

for (const [action, description] of Object.entries({
  archive: 'Save a local image archive',
  transfer: 'Copy the archive to the target',
  load: 'Import the archive on the target',
  upload: 'Upload a build context',
  clean: 'Remove temporary files for a tag',
})) {
  const cmd = tagged(command(action, description, action === 'archive' ? 'local' : 'required'));
  if (action === 'upload') cmd.argument('<path>');
  if (action === 'clean') cmd.option('--image', 'Also remove the specified image tag on the target');
  cmd.action((...args) => {
    const opts = cmd.opts();
    const config = load(opts);
    transfer(action, config.host, config.tag, args[0]);
    if (action === 'clean' && opts.image) run(config.host, ['docker', 'image', 'rm', config.tag]);
  });
}

command('folder-dump', 'Copy a folder with rsync', 'optional')
  .argument('<path>')
  .requiredOption('--source <directory>', 'Source folder')
  .action((path, opts) => folderDump(load(opts), path, opts.source));
command('database-dump', 'Stream a MySQL dump to a local folder', 'optional')
  .argument('<path>')
  .requiredOption('--code <name>', 'MySQL container')
  .requiredOption('--password-stdin', 'Read password from stdin')
  .option('--user <user>', 'MySQL user', 'root')
  .option('--database <name>', 'Database', 'data')
  .option('--engine <name>', 'Database engine', 'mysql')
  .action((path, opts) => databaseDump(load(opts), path, opts));
command('publish', 'Install an nginx site', 'optional').action((opts) => publish(load(opts), false));
command('ssl', 'Request a certificate with Certbot', 'optional').action((opts) => publish(load(opts), true));

try {
  cli.parse();
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Command failed');
  process.exitCode = 1;
}
