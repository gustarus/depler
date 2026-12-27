"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.quote = quote;
exports.line = line;
exports.execute = execute;
exports.run = run;
exports.script = script;
exports.step = step;
const node_child_process_1 = require("node:child_process");
const node_perf_hooks_1 = require("node:perf_hooks");
function quote(text) {
    return "'" + text.replaceAll("'", "'\\''") + "'";
}
function line(args) {
    return args.map(quote).join(' ');
}
function execute(args, io = {}) {
    const result = (0, node_child_process_1.spawnSync)(args[0], args.slice(1), {
        input: io.input,
        encoding: 'utf8',
        stdio: [io.input === undefined ? 'ignore' : 'pipe', io.capture ? 'pipe' : io.output ?? 'inherit', 'inherit'],
    });
    if (result.error || result.status !== 0) {
        throw new Error(`${args[0]} failed (${result.error?.name ?? result.signal ?? result.status})`);
    }
    return result.stdout?.trim() ?? '';
}
function run(host, args, io) {
    return execute(host ? ['ssh', '-T', '--', host, line(args)] : args, io);
}
// Send scripts containing inline configuration over stdin, never in ssh arguments.
function script(host, body) {
    run(host, ['sh', '-s'], { input: 'set -eu\n' + body + '\n' });
}
function step(label, fn) {
    const started = node_perf_hooks_1.performance.now();
    console.error(`[depler] ${label}`);
    try {
        return fn();
    }
    finally {
        console.error(`[depler] ${label} took ${((node_perf_hooks_1.performance.now() - started) / 1000).toFixed(2)}s`);
    }
}
