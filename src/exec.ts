import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';

export function quote(text: string): string {
  return "'" + text.replaceAll("'", "'\\''") + "'";
}

export function line(args: string[]) {
  return args.map(quote).join(' ');
}

type IO = { input?: string; capture?: boolean; output?: number };

export function execute(args: string[], io: IO = {}): string {
  const result = spawnSync(args[0], args.slice(1), {
    input: io.input,
    encoding: 'utf8',
    stdio: [io.input === undefined ? 'ignore' : 'pipe', io.capture ? 'pipe' : io.output ?? 'inherit', 'inherit'],
  });
  if (result.error || result.status !== 0) {
    throw new Error(`${args[0]} failed (${result.error?.name ?? result.signal ?? result.status})`);
  }
  return result.stdout?.trim() ?? '';
}

export function run(host: string, args: string[], io?: IO) {
  return execute(host ? ['ssh', '-T', '--', host, line(args)] : args, io);
}

// Send scripts containing inline configuration over stdin, never in ssh arguments.
export function script(host: string, body: string) {
  run(host, ['sh', '-s'], { input: 'set -eu\n' + body + '\n' });
}

export function step<T>(label: string, fn: () => T): T {
  const started = performance.now();
  console.error(`[depler] ${label}`);
  try {
    return fn();
  } finally {
    console.error(`[depler] ${label} took ${((performance.now() - started) / 1000).toFixed(2)}s`);
  }
}
