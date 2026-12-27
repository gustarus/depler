const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { spawnSync } = require('node:child_process');
const { buildArgs } = require('../dist/build');
const { load, flags } = require('../dist/config');
const { rolloutScript } = require('../dist/rollout');

delete process.env.BUILDX_BUILDER;
delete process.env.CI_REGISTRY_IMAGE;
const cli = resolve(__dirname, '../dist/index.js');
const registry = { host: '$CI_REGISTRY', path: '$CI_PROJECT_PATH', username: 'test', password: '$CI_JOB_TOKEN' };
const cache = { enabled: true, builder: 'depler-ci', mode: 'max' };
function setup(t, config = {}) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'depler-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'config.json');
  const log = join(dir, 'calls');
  const save = (data) => fs.writeFileSync(file, JSON.stringify(data));
  save(config);
  const shim = (name, body) =>
    fs.writeFileSync(join(dir, name), '#!/bin/sh\nset -eu\n' + body + '\n', { mode: 0o700 });
  shim('ssh', 'test "$3" = target; exec sh -c "$4"');
  shim(
    'docker',
    `if [ "$1" = --config ]; then shift 2; fi
echo "$*" >> "$LOG"
case "$1" in
  login) test "$(cat)" = "$CI_JOB_TOKEN";;
  build) test "$FAIL" != build;;
  buildx) test "$2" != "$FAIL";;
  create) echo next;;
  ps) echo previous;;
  inspect) case "$3" in
    *Name*) echo /app;;
    *AutoRemove*) echo false;;
    *Running*) echo true;;
    *Healthcheck*) echo CMD;;
    *Status*) echo "$STATE";;
  esac;;
esac`
  );
  const env = {
    PATH: dir + ':' + process.env.PATH,
    LOG: log,
    STATE: 'running',
    FAIL: '',
    CI_REGISTRY: 'example.com:5000',
    CI_PROJECT_PATH: 'group/app',
    CI_JOB_TOKEN: "private '$token",
  };
  function invoke(args, input = '', success = true) {
    const result = spawnSync(process.execPath, [cli, ...args.split(' '), '--config', file], {
      input,
      env,
      encoding: 'utf8',
    });
    const output = result.stdout + result.stderr;
    assert.equal(result.status === 0, success, output);
    assert.ok(!output.includes(env.CI_JOB_TOKEN));
    return output;
  }
  return { dir, file, save, env, invoke, calls: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '') };
}

test('cache defaults off, registry cache supports a cold override and rejects tag collisions', (t) => {
  const { file, save } = setup(t);
  const args = (options) => buildArgs(load({ config: file }), 'app:v1', './path with spaces', options);
  assert.ok(args().includes('--no-cache'));
  const conf = { build: { cache: { ...cache, ref: 'app:buildcache' } } };
  save(conf);
  assert.deepEqual(args().slice(0, 6), ['docker', 'buildx', 'build', '--builder', 'depler-ci', '--load']);
  assert.ok(args().includes('type=registry,ref=app:buildcache,mode=max,ignore-error=true'));
  assert.equal(args().at(-1), './path with spaces');
  assert.ok(args({ cache: false }).includes('--no-cache'));
  assert.ok(!args({ cache: false }).includes('--cache-to'));
  save({ ...conf, image: { 'no-cache': true } });
  assert.ok(args().includes('--load'));
  assert.ok(!args().includes('--cache-to'));
  save({ build: { cache: { enabled: true, ref: 'app:v1' } } });
  assert.throws(args, /different tags/);
});

test('legacy quoted values, empty values, digits and literal dollar signs', (t) => {
  const { file } = setup(t, {
    container: { env: ['KEY="${VAR2}"', 'BLANK=${BLANK}', 'DOLLAR=$$HOME'], logOpt: ['a', 'b'] },
  });
  process.env.VAR2 = "a '$HOME' b";
  process.env.BLANK = '';
  try {
    const config = load({ config: file });
    assert.deepEqual(config.container.env, ["KEY=a '$HOME' b", 'BLANK=', 'DOLLAR=$HOME']);
    assert.deepEqual(flags({ 'log-opt': config.container['log-opt'] }), ['--log-opt', 'a', '--log-opt', 'b']);
  } finally {
    delete process.env.VAR2;
    delete process.env.BLANK;
  }
});

test('server environment writes are atomic, private and key-only', (t) => {
  const { dir, save, invoke } = setup(t);
  const file = join(dir, "dir 'one", '.env');
  save({ environment: { file, required: ['TOKEN2'] }, container: { env: ['IGNORED=${UNDEFINED}'] } });
  const secret = "v $a=*' x";
  assert.ok(!invoke('env sync --host target', 'TOKEN2=' + secret + '\r\n').includes(secret));
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(invoke('env list --host target'), 'TOKEN2\n');
  invoke('env set B --host target', 'more');
  invoke('env unset B --host target');
  invoke('env validate --host target');
  for (const bad of ['', 'TOKEN2=\n', 'K=value', 'TOKEN2=a\nTOKEN2=b', 'TOKEN2=a\nbad']) {
    invoke('env sync --host target', bad, false);
    assert.equal(fs.readFileSync(file, 'utf8'), 'TOKEN2=' + secret + '\n');
  }
  invoke('env set TOKEN2', 'two\nlines', false);
  invoke('env unset TOKEN2');
  assert.match(invoke('env validate', '', false), /TOKEN2/);
});

const deploy = 'deploy --code app --host target --as registry --release v2 .';
test('registry deploy uses stdin, a separate cache and the same release everywhere', (t) => {
  const { invoke, calls } = setup(t, { registry, build: { cache } });
  invoke(deploy.replace('deploy', 'validate'));
  assert.equal(calls(), '');
  invoke(deploy);
  const trace = calls();
  assert.equal(trace.match(/^login /gm).length, 2);
  assert.ok(!trace.includes("private '"));
  assert.match(trace, /ref=example.com:5000\/group\/app:buildcache/);
  assert.equal(trace.match(/example.com:5000\/group\/app:v2/g).length, 4);
  assert.ok(trace.indexOf('create ') < trace.indexOf('stop previous'));
  assert.match(trace, /rm previous/);
});

test('preflight and failing builds cannot reach push or replacement', (t) => {
  const { save, invoke, calls, env } = setup(t, { registry, container: { env: ['TOKEN=${MISSING2}'] } });
  assert.match(invoke(deploy, '', false), /MISSING2/);
  assert.equal(calls(), '');
  save({ registry, build: { cache } });
  env.FAIL = 'build';
  invoke(deploy + ' --no-cache', '', false);
  assert.match(calls(), /--no-cache/);
  assert.doesNotMatch(calls(), /cache-to|push|create|stop/);
});

test('unhealthy candidate is removed by ID and the original container restarts', (t) => {
  const { invoke, env, calls } = setup(t, {
    health: { enabled: true },
    container: { network: ['primary', 'extra'] },
  });
  env.STATE = 'running:unhealthy';
  invoke('redeploy --code app --host target --tag app:previous', '', false);
  assert.match(calls(), /network connect extra next\n.*\nrm -f next\nrename previous app\nstart previous/);
  assert.doesNotMatch(calls(), /build|rm previous/);
});

test('reject unsafe options and invalid image paths', (t) => {
  const { invoke, calls } = setup(t);
  invoke('clean --host target --tag a/../../x:v', '', false);
  invoke('run --host target --code test;echo --tag app:v', '', false);
  assert.equal(calls(), '');
  assert.throws(() => load({ host: '-oProxyCommand=foo' }));
});

test('rollout does not evaluate shell syntax in inline values', (t) => {
  const { dir, save, file, invoke, calls } = setup(t);
  const sentinel = join(dir, 'unexpected');
  save({ container: { env: [`A='$(touch ${sentinel})'`] } });
  invoke('run --host target --code app --tag app:v');
  assert.equal(fs.existsSync(sentinel), false);
  assert.ok(!calls().includes('$(touch'));
  assert.match(calls(), /--env-file/);
  save({ container: { rm: true } });
  assert.throws(() => rolloutScript(load({ code: 'app', config: file }), 'app:v'));
});

test('nginx template works in a clean install with multiple upstreams', (t) => {
  const { dir, save, invoke } = setup(t);
  save({
    public: { name: 'example.test', directory: dir, restart: false },
    proxy: [{ port: 80 }, { port: 4000, location: '/api' }],
  });
  invoke('publish');
  const site = fs.readFileSync(join(dir, 'example.test'), 'utf8');
  assert.match(site, /location \/api/);
  assert.match(site, /localhost:4000/);
  assert.doesNotMatch(site, /<%|@SERVER/);
});

test('GitLab cache opt-in creates and removes an isolated builder, even on failure', (t) => {
  const { invoke, env, calls } = setup(t, { registry });
  Object.assign(env, { GITLAB_CI: 'true', FAIL: 'build' });
  invoke(deploy + ' --cache', '', false);
  const trace = calls();
  const id = trace.match(/buildx create --driver docker-container --name (depler-[a-f0-9-]+)/)[1];
  assert.ok(trace.includes('buildx build --builder ' + id));
  assert.ok(trace.includes('buildx rm ' + id));
  assert.doesNotMatch(trace, /push /);
});

for (const failure of ['', 'create', 'build', 'rm']) {
  test('GitLab TLS context is scoped to the auto builder on ' + (failure || 'success'), (t) => {
    const { invoke, env, calls } = setup(t, { registry });
    Object.assign(env, {
      GITLAB_CI: 'true', DOCKER_TLS_VERIFY: '1',
      DOCKER_HOST: 'tcp://docker:2376', DOCKER_CERT_PATH: '/certs/client', FAIL: failure,
    });
    invoke('build --cache --tag app:v1 .', '', !failure || failure === 'rm');
    const trace = calls();
    const id = trace.match(/context create (depler-[a-f0-9-]+)-tls/)[1];
    assert.ok(trace.includes('buildx create --driver docker-container --name ' + id + ' ' + id + '-tls'));
    assert.equal(trace.includes('buildx rm ' + id), failure !== 'create');
    assert.ok(trace.trimEnd().endsWith('context rm ' + id + '-tls'));
  });
}

test('GitLab clean override disables cache without needing buildx', (t) => {
  const { invoke, env, calls } = setup(t, {
    registry,
    build: { cache: { enabled: true } },
    image: { 'no-cache-filter': 'tested' },
  });
  Object.assign(env, { GITLAB_CI: 'true' });
  invoke('build --tag app:v1 --no-cache .');
  assert.match(calls(), /--no-cache /);
  assert.doesNotMatch(calls(), /buildx|cache-from|cache-to|no-cache-filter/);
});

test('database dump streams stdin and cleans failed output', (t) => {
  const { dir, invoke, calls } = setup(t);
  const folder = join(dir, 'backup');
  const args = 'database-dump --code mysql --host target --password-stdin ' + folder;
  invoke(args, 'only-on-stdin');
  assert.doesNotMatch(calls(), /only-on-stdin/);
  assert.equal(fs.readdirSync(folder).length, 1);
  assert.equal(fs.statSync(join(folder, fs.readdirSync(folder)[0])).mode & 0o777, 0o600);
  fs.writeFileSync(join(dir, 'docker'), '#!/bin/sh\nexit 1\n');
  invoke(args, 'only-on-stdin', false);
  assert.equal(fs.readdirSync(folder).length, 1);
});

test('projects without tests can use registry caching without a test stage', (t) => {
  const { dir, invoke, calls } = setup(t, { registry });
  fs.writeFileSync(join(dir, 'Dockerfile'), 'FROM alpine\n');
  invoke('build --cache --tag app:v1 ' + dir);
  assert.match(calls(), /--cache-to/);
  assert.doesNotMatch(calls(), /--no-cache-filter/);
});

test('deploy and validate enforce --with-tests before any login or transfer', (t) => {
  const { dir, invoke, calls } = setup(t, { registry });
  fs.writeFileSync(join(dir, 'Dockerfile'), 'FROM alpine\n');
  for (const command of ['deploy', 'validate']) {
    const args = deploy.replace('deploy', command).slice(0, -1) + dir;
    assert.match(invoke(args + ' --with-tests', '', false), /Missing mandatory Dockerfile stage tested/);
  }
  assert.equal(calls(), '');
});

test('--with-tests requires the tested stage and refreshes downstream layers', (t) => {
  const { dir, invoke, calls } = setup(t, { registry });
  const args = 'build --cache --with-tests --tag app:v1 ' + dir;
  fs.writeFileSync(join(dir, 'Dockerfile'), 'FROM alpine AS dependencies\n');
  assert.match(invoke(args, '', false), /Missing mandatory Dockerfile stage/);
  assert.equal(calls(), '');
  fs.appendFileSync(join(dir, 'Dockerfile'), 'FROM dependencies AS tested\nRUN true\nFROM scratch AS runtime\n');
  assert.match(invoke(args, '', false), /Build target must depend on the tested stage/);
  fs.appendFileSync(join(dir, 'Dockerfile'), 'COPY --from=tested /app /app\n');
  invoke(args);
  assert.match(calls(), /--no-cache-filter tested --no-cache-filter runtime/);
  fs.appendFileSync(join(dir, 'Dockerfile'), 'FROM runtime\n');
  assert.match(invoke(args), /Using a clean build/);
  const last = calls().trimEnd().split('\n').at(-1);
  assert.match(last, /--no-cache /);
  assert.doesNotMatch(last, /cache-from|cache-to|no-cache-filter/);
});
