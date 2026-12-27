const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
const { load } = require('../dist/config'),
  { rolloutScript, rollout } = require('../dist/rollout');
const code = 'depler-check-' + require('node:crypto').randomUUID();
const tag = code + ':test';
const { writeFileSync, mkdtempSync, rmSync } = require('node:fs');
const context = mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'depler-image-'));
writeFileSync(context + '/Dockerfile', 'FROM alpine:3.20\nCMD ["sleep", "180"]\n');
const config = context + '/cfg.json';
function replace(cmd, requireHealth = true) {
  writeFileSync(
    config,
    JSON.stringify({
      health: requireHealth ? { enabled: true, timeout: 10, interval: 1 } : undefined,
      container: {
        label: 'depler.test=' + code,
        'stop-timeout': 1,
        ...(cmd && { 'health-cmd': cmd, 'health-interval': '1s', 'health-retries': 1 }),
        env: ['CHECK=it\u0027s "literal" $VAR'],
      },
    })
  );
  const c = load({ code, config });
  rollout(c, rolloutScript(c, tag));
}
docker('build', '--network=none', '-t', tag, context);
try {
  const id = () => docker('inspect', '-f', '{{.Id}}', code);
  const started = () => docker('inspect', '-f', '{{.State.StartedAt}}', code);
  replace(undefined, false);
  assert.equal(docker('inspect', '-f', '{{.State.Status}}', code), 'running');
  const original = [id(), started()];
  assert.throws(() => replace(undefined));
  assert.deepEqual([id(), started()], original);
  assert.equal(docker('inspect', '-f', '{{.State.Status}}', code), 'running');
  console.log('Default rollout without HEALTHCHECK and preflight rejection OK');
  replace('true');
  const prev = id();
  assert.throws(() => replace('false'));
  assert.equal(id(), prev);
  assert.equal(docker('inspect', '-f', '{{.State.Running}}', code), 'true');
  replace('true');
  assert.notEqual(id(), prev);
  assert.equal(docker('exec', code, 'printenv', 'CHECK'), 'it\'s "literal" $VAR');
  console.log('Docker rollout and rollback OK');
} finally {
  for (let id of docker('ps', '-aq', '--filter', 'label=depler.test=' + code)
    .split('\n')
    .filter(Boolean))
    docker('rm', '-f', id);
  docker('image', 'rm', tag);
  rmSync(context, { recursive: true, force: true });
}
