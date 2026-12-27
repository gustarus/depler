"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.folderDump = folderDump;
exports.databaseDump = databaseDump;
exports.publish = publish;
const node_fs_1 = require("node:fs");
const node_os_1 = require("node:os");
const node_path_1 = require("node:path");
const config_1 = require("./config");
const exec_1 = require("./exec");
function destination(path) {
    const dir = (0, node_path_1.resolve)(path.replace(/^~(?=\/|$)/, (0, node_os_1.homedir)()));
    (0, node_fs_1.mkdirSync)(dir, { recursive: true });
    return dir;
}
function folderDump(config, path, source) {
    const folder = (0, config_1.string)(source, 'source directory', /^[\w~./-]+$/).replace(/\/?$/, '/');
    (0, exec_1.execute)([
        'rsync',
        '-ra',
        '--progress',
        '--',
        config.host ? config.host + ':' + folder : folder,
        destination(path),
    ]);
}
function databaseDump(config, path, opts) {
    (0, config_1.check)(opts.engine === 'mysql', 'Only MySQL is supported');
    const user = (0, config_1.string)(opts.user, 'MySQL user', config_1.namePattern);
    const db = (0, config_1.string)(opts.database, 'database', config_1.namePattern);
    const password = (0, config_1.string)((0, node_fs_1.readFileSync)(0, 'utf8').replace(/\r?\n$/, ''), 'password on stdin');
    const target = (0, node_path_1.join)(destination(path), config.code + '-' + new Date().toISOString().replaceAll(':', '-') + '.sql');
    const fd = (0, node_fs_1.openSync)(target, 'wx', 0o600);
    try {
        (0, exec_1.run)(config.host, [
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
        ], { input: password + '\n', output: fd });
    }
    catch (error) {
        (0, node_fs_1.unlinkSync)(target);
        throw error;
    }
    finally {
        (0, node_fs_1.closeSync)(fd);
    }
}
function install(host, path, content, mode) {
    (0, exec_1.run)(host, [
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
    ], { input: content });
}
function publish(config, ssl) {
    const { host, site } = config;
    const name = (0, config_1.string)(site.name, 'public.name', config_1.namePattern);
    if (ssl) {
        (0, exec_1.run)(host, ['sudo', 'certbot', ...(0, config_1.flags)({ ...config.certbot, d: name })]);
    }
    else {
        (0, config_1.check)(site.tool === 'nginx', 'Only nginx is supported');
        const port = (0, config_1.string)(String(site.port), 'public.port', /^\d+$/);
        const filename = name + (port === '80' ? '' : '.' + port);
        const target = (0, node_path_1.join)((0, config_1.string)(site.directory, 'public.directory', /^\/[\w./-]+$/), filename);
        const credentials = (0, node_path_1.join)((0, config_1.string)(site.credentials, 'public.credentials', /^\/[\w./-]+$/), filename);
        const { restrict, credentials: users } = config.access;
        const template = (0, node_fs_1.readFileSync)((0, node_path_1.join)(__dirname, '../templates/server.conf'), 'utf8');
        const server = template
            .replace('@SERVER_NAME@', name)
            .replace('@SERVER_PORT@', port)
            .replace('@ACCESS@', restrict ? `auth_basic "Restricted area";\n  auth_basic_user_file ${credentials};` : '')
            .replace(/<% LOOP %>\n([\s\S]*?)\n  <% END %>/, (_, block) => config.proxies
            .map((p) => block
            .replace('@LOCATION@', (0, config_1.string)(p.location ?? '/', 'proxy.location', /^\/[\w./-]*$/))
            .replace('@TARGET_NAME@', (0, config_1.string)(p.name ?? 'localhost', 'proxy.name', config_1.namePattern))
            .replace('@TARGET_PORT@', (0, config_1.string)(String(p.port ?? 80), 'proxy.port', /^\d+$/)))
            .join('\n'));
        if (restrict) {
            (0, config_1.check)(users && typeof users === 'object' && Object.keys(users).length, 'Provide htpasswd entries');
            const text = Object.entries(users)
                .map(([k, v]) => (0, config_1.string)(k, 'access user', config_1.namePattern) + ':' + (0, config_1.string)(v, 'htpasswd hash'))
                .join('\n');
            install(host, credentials, text + '\n', '640');
        }
        install(host, target, server, '644');
    }
    if (ssl ? config.ssl.restart : site.restart) {
        (0, exec_1.run)(host, ['sudo', 'nginx', '-t']);
        (0, exec_1.run)(host, ['sudo', 'service', 'nginx', 'restart']);
    }
}
