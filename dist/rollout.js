"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.rolloutScript = rolloutScript;
exports.rollout = rollout;
const node_crypto_1 = require("node:crypto");
const config_1 = require("./config");
const exec_1 = require("./exec");
const environment_1 = require("./environment");
function rolloutScript(config, tag) {
    const { code, container, health } = config;
    const { file } = (0, environment_1.settings)(config);
    (0, config_1.check)(!container['env-file'] || container['env-file'] === file, 'Conflicting environment files');
    (0, config_1.check)(container.detach === true && !container.rm && !container.name && !container.d, 'Rollout needs a detached, named container without automatic removal');
    (0, config_1.check)(typeof health.enabled === 'boolean', 'Invalid health.enabled');
    for (const key of ['interval', 'timeout']) {
        const n = health[key];
        (0, config_1.check)(typeof n === 'number' && Number.isInteger(n) && n > 0 && n <= 86400, `Invalid health.${key}`);
    }
    const networks = (0, config_1.list)(container.network);
    for (const network of networks)
        (0, config_1.string)(network, 'network name', config_1.namePattern);
    (0, config_1.check)(new Set(networks).size === networks.length, 'Duplicate network');
    delete container.detach;
    container.network = networks[0];
    container['env-file'] = file;
    const inline = (0, config_1.list)(container.env);
    for (const entry of inline) {
        (0, config_1.check)(config_1.keyPattern.test(entry.split('=', 1)[0]) && !/[\r\n\0]/.test(entry), 'Expected a single-line container.env entry');
    }
    delete container.env;
    const suffix = (0, node_crypto_1.randomUUID)();
    const create = (0, exec_1.line)(['docker', 'create', '--name', code + '-next-' + suffix, ...(0, config_1.flags)(container)]) +
        (inline.length ? ' --env-file "$inline"' : '') +
        ' ' +
        (0, exec_1.quote)(tag);
    const prepare = networks
        .filter((n) => !['host', 'bridge', 'none'].includes(n))
        .map((n) => `docker network inspect ${(0, exec_1.quote)(n)} >/dev/null 2>&1 || docker network create ${(0, exec_1.quote)(n)} >/dev/null`);
    const connect = networks.slice(1).map((n) => `docker network connect ${(0, exec_1.quote)(n)} "$next"`);
    // The target holds the lock across replacement and recovery, including SSH disconnects.
    return `
name=${(0, exec_1.quote)(code)}
lock="/tmp/depler-$name.lock"
mkdir "$lock" || { echo "Deployment lock busy for $name" >&2; exit 1; }
next=''
old=''
renamed=no
restart=no
committed=no
inline=''
finish() {
  result=$?
  trap - EXIT HUP INT TERM
  set +e
  if [ "$committed" = no ]; then
    if [ -n "$next" ]; then docker rm -f "$next" >/dev/null || echo "Cannot remove candidate $next" >&2; fi
    if [ "$renamed" = yes ]; then docker rename "$old" "$name" || echo "Cannot restore name for $old" >&2; fi
    if [ "$restart" = yes ]; then docker start "$old" >/dev/null || echo "Cannot restart $old" >&2; fi
  fi
  if [ -n "$inline" ]; then rm -f "$inline"; fi
  rmdir "$lock"
  exit "$result"
}
trap finish EXIT
trap 'exit 1' HUP INT TERM
${prepare.join('\n')}
old=$(docker ps -aq --no-trunc --filter ${(0, exec_1.quote)('name=^/' + code.replaceAll('.', '\\.') + '$')})
if [ -n "$old" ]; then
  test "$(docker inspect -f '{{.Name}}' "$old")" = "/$name"
  test "$(docker inspect -f '{{.HostConfig.AutoRemove}}' "$old")" = false || { echo "Cannot roll back an auto-remove container" >&2; exit 1; }
fi
${inline.length
        ? `umask 077
inline=$(mktemp)
printf '%s\\n' ${(0, exec_1.line)(inline)} > "$inline"`
        : ''}
next=$(${create})
if [ -n "$inline" ]; then rm -f "$inline"; inline=''; fi
test -n "$next"
${health.enabled
        ? `probe=$(docker inspect -f '{{if .Config.Healthcheck}}{{index .Config.Healthcheck.Test 0}}{{end}}' "$next")
test "$probe" != NONE && test -n "$probe" ||
  { echo "Docker HEALTHCHECK required" >&2; exit 1; }`
        : ''}
if [ -n "$old" ]; then
  running=$(docker inspect -f '{{.State.Running}}' "$old")
  if [ "$running" = true ]; then
    restart=yes
    docker stop "$old" >/dev/null
  fi
  docker rename "$old" "$name-previous-${suffix}"
  renamed=yes
fi
docker rename "$next" "$name"
docker start "$next" >/dev/null
${connect.join('\n')}
deadline=$(( $(date +%s) + ${health.timeout} ))
while :; do
  state=$(docker inspect -f '{{.State.Status}}${health.enabled ? ':{{if .State.Health}}{{.State.Health.Status}}{{end}}' : ''}' "$next")
  case "$state" in
    ${health.enabled ? 'running:healthy' : 'running'}) break ;;
    running:starting) ;;
    *) echo "Unexpected container state $state" >&2; exit 1 ;;
  esac
  remaining=$(( deadline - $(date +%s) ))
  if [ "$remaining" -le 0 ]; then echo "Health check timed out" >&2; exit 1; fi
  if [ "$remaining" -gt ${health.interval} ]; then remaining=${health.interval}; fi
  sleep "$remaining"
done
committed=yes
if [ -n "$old" ]; then docker rm "$old" >/dev/null || echo "Previous container retained as $old" >&2; fi
echo "Started $name ($next)"
`;
}
function rollout(config, body) {
    (0, exec_1.step)('Replace container', () => {
        (0, environment_1.verifyFile)(config);
        (0, exec_1.script)(config.host, body);
    });
}
