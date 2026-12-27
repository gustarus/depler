import { readFileSync } from 'node:fs';
import defaults from './defaults.json';

export type Options = Record<string, unknown>;
export type Config = ReturnType<typeof load>;

export function check(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

export function string(value: unknown, name: string, pattern = /^.+$/): string {
  check(typeof value === 'string' && pattern.test(value) && !value.includes('\0'), `Invalid or missing ${name}`);
  return value;
}

export const namePattern = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;
export const keyPattern = /^[A-Za-z_][A-Za-z_0-9]*$/;
export const tagPattern =
  /^(?:[a-z0-9][a-z0-9.-]*(?::\d+)?\/)?[a-z0-9]+(?:[._-]+[a-z0-9]+)*(?:\/[a-z0-9]+(?:[._-]+[a-z0-9]+)*)*:[\w][\w.-]{0,127}$/;

export function object(value: unknown, name: string): Options {
  if (value === undefined) return {};
  check(value && typeof value === 'object' && !Array.isArray(value), `Invalid ${name}`);
  return value as Options;
}

export function list(value: unknown): string[] {
  const values = value === undefined ? [] : Array.isArray(value) ? value : [value];
  check(
    values.every((v) => typeof v === 'string'),
    'Expected a string or list of strings'
  );
  return values;
}

// Expand only the sections used by the command. Values never pass through a shell.
function expand(value: unknown, section: string): unknown {
  if (Array.isArray(value)) return value.map((v) => expand(v, section));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, expand(v, section + '.' + k)]));
  }
  if (typeof value !== 'string') return value;
  if (['container.env', 'image.build-arg', 'image.buildArg'].includes(section)) {
    value = value.replace(/^(\w+=)"(.*)"$/, '$1$2');
  }
  const text = value as string;
  const pattern = section.startsWith('registry.') ? /\$\$|\$\{(\w+)\}|\$([A-Za-z_]\w*)/g : /\$\$|\$\{(\w+)\}/g;
  return text.replace(pattern, (match, braced, bare) => {
    if (match === '$$') return '$';
    const key = braced || bare;
    check(Object.hasOwn(process.env, key), `Missing variable ${key} in ${section}`);
    return process.env[key]!;
  });
}

function kebab(key: string) {
  return key.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase());
}

export function load(cli: Options) {
  let raw: Options = {};
  if (cli.config) {
    const data = readFileSync(String(cli.config), 'utf8');
    try {
      raw = object(JSON.parse(data), 'config');
    } catch {
      throw new Error('Expected a JSON configuration object');
    }
  }
  check(!raw.commands && !raw.default, 'Migrate default and commands to top-level settings');
  const section = (key: string, base: Options = {}) => {
    const input = object(raw[key], key);
    const merged = { ...base, ...input };
    if (['container', 'image', 'certbot'].includes(key)) {
      return Object.fromEntries(Object.entries(merged).map(([k, v]) => [kebab(k), expand(v, key + '.' + k)]));
    }
    return expand(merged, key) as Options;
  };
  const get = (key: string) => cli[key] ?? expand(raw[key], key);
  const host = get('host') ?? '';
  if (host !== '') string(host, 'SSH host', /^(?:[\w.][\w.-]*@)?[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/);
  return {
    host: host as string,
    get code() {
      return string(get('code'), 'container code', namePattern);
    },
    get tag() {
      return string(get('tag'), 'image tag', tagPattern);
    },
    get release() {
      return get('release');
    },
    get strategy() {
      return string(get('as') ?? defaults.as, 'strategy', /^(image|source|registry)$/);
    },
    get image() {
      return section('image');
    },
    get container() {
      return section('container', defaults.container);
    },
    get build() {
      return section('build');
    },
    get health() {
      return section('health', defaults.health);
    },
    get registry() {
      return section('registry');
    },
    get environment() {
      const file = object(raw.container, 'container');
      return section('environment', { ...defaults.environment, file: file['env-file'] ?? file.envFile });
    },
    get site() {
      return section('public', defaults.public);
    },
    get access() {
      return section('access', defaults.access);
    },
    get proxies() {
      const items = raw.proxy ?? {};
      return (Array.isArray(items) ? items : [items]).map((p) => object(expand(p, 'proxy'), 'proxy'));
    },
    get certbot() {
      return section('certbot', defaults.certbot);
    },
    get ssl() {
      return section('ssl', defaults.ssl);
    },
  };
}

export function flags(options: Options): string[] {
  const args: string[] = [];
  for (const [key, values] of Object.entries(options)) {
    check(/^[A-Za-z][\w-]*$/.test(key), 'Invalid option name');
    const flag = (key.length === 1 ? '-' : '--') + key;
    for (const value of Array.isArray(values) ? values : [values]) {
      if (value === true) args.push(flag);
      else if (value !== false && value !== undefined) {
        check(
          (typeof value === 'string' || typeof value === 'number') && !String(value).includes('\0'),
          `Invalid ${flag}`
        );
        args.push(flag, String(value));
      }
    }
  }
  return args;
}
