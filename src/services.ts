import { closeSync, mkdirSync, openSync, readFileSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { check, Config, flags, namePattern, Options, string } from './config';
import { execute, run } from './exec';

function destination(path: string) {
  const dir = resolve(path.replace(/^~(?=\/|$)/, homedir()));
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function folderDump(config: Config, path: string, source: string) {
  const folder = string(source, 'source directory', /^[\w~./-]+$/).replace(/\/?$/, '/');
  execute([
    'rsync',
    '-ra',
    '--progress',
    '--',
    config.host ? config.host + ':' + folder : folder,
    destination(path),
  ]);
}

export function databaseDump(config: Config, path: string, opts: Options) {
  check(opts.engine === 'mysql', 'Only MySQL is supported');
  const user = string(opts.user, 'MySQL user', namePattern);
  const db = string(opts.database, 'database', namePattern);
  const password = string(readFileSync(0, 'utf8').replace(/\r?\n$/, ''), 'password on stdin');
  const target = join(
    destination(path),
    config.code + '-' + new Date().toISOString().replaceAll(':', '-') + '.sql'
  );
  const fd = openSync(target, 'wx', 0o600);
  try {
    run(
      config.host,
      [
        'docker',
        'exec',
        '-i',
        config.code,
        'sh',
        '-c',
        'IFS= read -r MYSQL_PWD && export MYSQL_PWD && exec mysqldump --user="$1" "$2"',
        'sh',
        user,
        db,
      ],
      { input: password + '\n', output: fd }
    );
  } catch (error) {
    unlinkSync(target);
    throw error;
  } finally {
    closeSync(fd);
  }
}

function install(host: string, path: string, content: string, mode: string) {
  run(
    host,
    [
      'sh',
      '-c',
      `set -eu
umask 077
mkdir -p "$(dirname "$1")"
tmp=$(mktemp "$1.XXXXXX")
trap 'rm -f "$tmp"' EXIT
cat > "$tmp"
chmod "$2" "$tmp"
mv -f "$tmp" "$1"`,
      'sh',
      path,
      mode,
    ],
    { input: content }
  );
}

export function publish(config: Config, ssl: boolean) {
  const { host, site } = config;
  const name = string(site.name, 'public.name', namePattern);
  if (ssl) {
    run(host, ['sudo', 'certbot', ...flags({ ...config.certbot, d: name })]);
  } else {
    check(site.tool === 'nginx', 'Only nginx is supported');
    const port = string(String(site.port), 'public.port', /^\d+$/);
    const filename = name + (port === '80' ? '' : '.' + port);
    const target = join(string(site.directory, 'public.directory', /^\/[\w./-]+$/), filename);
    const credentials = join(string(site.credentials, 'public.credentials', /^\/[\w./-]+$/), filename);
    const { restrict, credentials: users } = config.access;
    const template = readFileSync(join(__dirname, '../templates/server.conf'), 'utf8');
    const server = template
      .replace('@SERVER_NAME@', name)
      .replace('@SERVER_PORT@', port)
      .replace('@ACCESS@', restrict ? `auth_basic "Restricted area";\n  auth_basic_user_file ${credentials};` : '')
      .replace(/<% LOOP %>\n([\s\S]*?)\n  <% END %>/, (_, block: string) =>
        config.proxies
          .map((p) =>
            block
              .replace('@LOCATION@', string(p.location ?? '/', 'proxy.location', /^\/[\w./-]*$/))
              .replace('@TARGET_NAME@', string(p.name ?? 'localhost', 'proxy.name', namePattern))
              .replace('@TARGET_PORT@', string(String(p.port ?? 80), 'proxy.port', /^\d+$/))
          )
          .join('\n')
      );
    if (restrict) {
      check(users && typeof users === 'object' && Object.keys(users).length, 'Provide htpasswd entries');
      const text = Object.entries(users)
        .map(([k, v]) => string(k, 'access user', namePattern) + ':' + string(v, 'htpasswd hash'))
        .join('\n');
      install(host, credentials, text + '\n', '640');
    }
    install(host, target, server, '644');
  }
  if (ssl ? config.ssl.restart : site.restart) {
    run(host, ['sudo', 'nginx', '-t']);
    run(host, ['sudo', 'service', 'nginx', 'restart']);
  }
}
