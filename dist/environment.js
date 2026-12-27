"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.settings = settings;
exports.verifyFile = verifyFile;
exports.environment = environment;
const node_fs_1 = require("node:fs");
const config_1 = require("./config");
const exec_1 = require("./exec");
function settings(config) {
    const { file, required } = config.environment;
    const keys = (0, config_1.list)(required);
    (0, config_1.check)(keys.every((key) => config_1.keyPattern.test(key)), 'Invalid required environment variable name');
    (0, config_1.check)(file !== undefined || !keys.length, 'environment.required needs an environment file');
    return {
        file: file === undefined ? undefined : (0, config_1.string)(file, 'absolute environment file path', /^\/.*[^/]$/),
        keys,
    };
}
// Validate on the target. No file contents travel back to the client.
const inspect = String.raw `
inspect() {
  awk -v required="$2" -v listing="$3" '
    /^[ \t]*(#|$)/ {next}
    !/^[a-zA-Z_][a-zA-Z0-9_]*=/ {print "Invalid environment line " NR > "/dev/stderr"; bad=1; next}
    {
      key=substr($0,1,index($0,"=")-1)
      if (seen[key]++) {print "Duplicate key " key > "/dev/stderr"; bad=1}
      if (length($0)>length(key)+1) present[key]=1
      if (listing=="list") print key
    }
    END {
      n=split(required, keys, " ")
      for (i=1;i<=n;i++) if (!present[keys[i]]) {
        print "Missing or empty key " keys[i] > "/dev/stderr"; bad=1
      }
      exit bad
    }
  ' "$1"
}
`;
function verifyFile(config) {
    const { file } = settings(config);
    if (file)
        environment(config, 'validate');
}
function environment(config, action, key, from) {
    const { file, keys } = settings(config);
    (0, config_1.check)(file, 'Configure environment.file or container.env-file first');
    (0, config_1.check)(['list', 'validate', 'sync', 'set', 'unset'].includes(action), 'Unknown environment action');
    if (action === 'set' || action === 'unset')
        (0, config_1.string)(key, 'environment key', config_1.keyPattern);
    else
        (0, config_1.check)(key === undefined, 'Unexpected environment key');
    (0, config_1.check)(!from || action === 'sync', 'Only sync accepts --from');
    const header = `set -eu
file=${(0, exec_1.quote)(file)}
required=${(0, exec_1.quote)(keys.join(' '))}
${inspect}
`;
    if (action === 'list' || action === 'validate') {
        (0, exec_1.run)(config.host, [
            'sh',
            '-c',
            header +
                `test -f "$file" || { echo "Missing environment file" >&2; exit 1; }
inspect "$file" ${action === 'list' ? "'' list" : '"$required" validate'}`,
        ]);
        return;
    }
    let input = '';
    if (action !== 'unset') {
        (0, config_1.check)(from || !process.stdin.isTTY, 'Provide values via stdin or sync --from');
        input = (0, node_fs_1.readFileSync)(from || 0, 'utf8').replace(/\r\n/g, '\n');
        (0, config_1.check)(!/[\0\r]/.test(input), 'Invalid environment input');
        if (action === 'set') {
            input = input.replace(/\n$/, '');
            (0, config_1.check)(!input.includes('\n'), 'Expected one line on stdin');
            input = key + '=' + input + '\n';
        }
        else {
            (0, config_1.check)(/^[A-Za-z_]\w*=/m.test(input), 'Refusing to replace the file with an empty environment');
            if (!input.endsWith('\n'))
                input += '\n';
        }
    }
    const write = `
umask 077
if [ -L "$file" ] || { [ -e "$file" ] && [ ! -f "$file" ]; }; then
  echo "Expected a regular environment file" >&2
  exit 1
fi
mkdir -p "$(dirname "$file")"
mkdir "$file.lock" || { echo "Environment file is busy" >&2; exit 1; }
tmp=''
trap 'if [ -n "$tmp" ]; then rm -f "$tmp"; fi; rmdir "$file.lock"' EXIT
tmp=$(mktemp "$file.XXXXXX")
${action === 'sync'
        ? ''
        : `if [ -f "$file" ]; then
  inspect "$file" '' validate
  awk -F= -v key=${(0, exec_1.quote)(key)} '$1!=key' "$file" > "$tmp"
fi`}
cat >> "$tmp"
inspect "$tmp" ${action === 'sync' ? '"$required"' : "''"} validate
chmod 600 "$tmp"
mv -f "$tmp" "$file"
`;
    (0, exec_1.run)(config.host, ['sh', '-c', header + write], { input });
}
