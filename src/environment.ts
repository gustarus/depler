import { readFileSync } from 'node:fs';
import { check, Config, keyPattern, list, string } from './config';
import { quote, run } from './exec';

export function settings(config: Config) {
  const { file, required } = config.environment;
  const keys = list(required);
  check(
    keys.every((key) => keyPattern.test(key)),
    'Invalid required environment variable name'
  );
  check(file !== undefined || !keys.length, 'environment.required needs an environment file');
  return {
    file: file === undefined ? undefined : string(file, 'absolute environment file path', /^\/.*[^/]$/),
    keys,
  };
}

// Validate on the target. No file contents travel back to the client.
const inspect = String.raw`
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

export function verifyFile(config: Config) {
  const { file } = settings(config);
  if (file) environment(config, 'validate');
}

export function environment(config: Config, action: string, key?: string, from?: string) {
  const { file, keys } = settings(config);
  check(file, 'Configure environment.file or container.env-file first');
  check(['list', 'validate', 'sync', 'set', 'unset'].includes(action), 'Unknown environment action');
  if (action === 'set' || action === 'unset') string(key, 'environment key', keyPattern);
  else check(key === undefined, 'Unexpected environment key');
  check(!from || action === 'sync', 'Only sync accepts --from');

  const header = `set -eu
file=${quote(file)}
required=${quote(keys.join(' '))}
${inspect}
`;
  if (action === 'list' || action === 'validate') {
    run(config.host, [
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
    check(from || !process.stdin.isTTY, 'Provide values via stdin or sync --from');
    input = readFileSync(from || 0, 'utf8').replace(/\r\n/g, '\n');
    check(!/[\0\r]/.test(input), 'Invalid environment input');
    if (action === 'set') {
      input = input.replace(/\n$/, '');
      check(!input.includes('\n'), 'Expected one line on stdin');
      input = key + '=' + input + '\n';
    } else {
      check(/^[A-Za-z_]\w*=/m.test(input), 'Refusing to replace the file with an empty environment');
      if (!input.endsWith('\n')) input += '\n';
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
${
  action === 'sync'
    ? ''
    : `if [ -f "$file" ]; then
  inspect "$file" '' validate
  awk -F= -v key=${quote(key!)} '$1!=key' "$file" > "$tmp"
fi`
}
cat >> "$tmp"
inspect "$tmp" ${action === 'sync' ? '"$required"' : "''"} validate
chmod 600 "$tmp"
mv -f "$tmp" "$file"
`;
  run(config.host, ['sh', '-c', header + write], { input });
}
