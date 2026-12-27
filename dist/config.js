"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.tagPattern = exports.keyPattern = exports.namePattern = void 0;
exports.check = check;
exports.string = string;
exports.object = object;
exports.list = list;
exports.load = load;
exports.flags = flags;
const node_fs_1 = require("node:fs");
const defaults_json_1 = __importDefault(require("./defaults.json"));
function check(value, message) {
    if (!value)
        throw new Error(message);
}
function string(value, name, pattern = /^.+$/) {
    check(typeof value === 'string' && pattern.test(value) && !value.includes('\0'), `Invalid or missing ${name}`);
    return value;
}
exports.namePattern = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;
exports.keyPattern = /^[A-Za-z_][A-Za-z_0-9]*$/;
exports.tagPattern = /^(?:[a-z0-9][a-z0-9.-]*(?::\d+)?\/)?[a-z0-9]+(?:[._-]+[a-z0-9]+)*(?:\/[a-z0-9]+(?:[._-]+[a-z0-9]+)*)*:[\w][\w.-]{0,127}$/;
function object(value, name) {
    if (value === undefined)
        return {};
    check(value && typeof value === 'object' && !Array.isArray(value), `Invalid ${name}`);
    return value;
}
function list(value) {
    const values = value === undefined ? [] : Array.isArray(value) ? value : [value];
    check(values.every((v) => typeof v === 'string'), 'Expected a string or list of strings');
    return values;
}
// Expand only the sections used by the command. Values never pass through a shell.
function expand(value, section) {
    if (Array.isArray(value))
        return value.map((v) => expand(v, section));
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, expand(v, section + '.' + k)]));
    }
    if (typeof value !== 'string')
        return value;
    if (['container.env', 'image.build-arg', 'image.buildArg'].includes(section)) {
        value = value.replace(/^(\w+=)"(.*)"$/, '$1$2');
    }
    const text = value;
    const pattern = section.startsWith('registry.') ? /\$\$|\$\{(\w+)\}|\$([A-Za-z_]\w*)/g : /\$\$|\$\{(\w+)\}/g;
    return text.replace(pattern, (match, braced, bare) => {
        if (match === '$$')
            return '$';
        const key = braced || bare;
        check(Object.hasOwn(process.env, key), `Missing variable ${key} in ${section}`);
        return process.env[key];
    });
}
function kebab(key) {
    return key.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase());
}
function load(cli) {
    let raw = {};
    if (cli.config) {
        const data = (0, node_fs_1.readFileSync)(String(cli.config), 'utf8');
        try {
            raw = object(JSON.parse(data), 'config');
        }
        catch {
            throw new Error('Expected a JSON configuration object');
        }
    }
    check(!raw.commands && !raw.default, 'Migrate default and commands to top-level settings');
    const section = (key, base = {}) => {
        const input = object(raw[key], key);
        const merged = { ...base, ...input };
        if (['container', 'image', 'certbot'].includes(key)) {
            return Object.fromEntries(Object.entries(merged).map(([k, v]) => [kebab(k), expand(v, key + '.' + k)]));
        }
        return expand(merged, key);
    };
    const get = (key) => cli[key] ?? expand(raw[key], key);
    const host = get('host') ?? '';
    if (host !== '')
        string(host, 'SSH host', /^(?:[\w.][\w.-]*@)?[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/);
    return {
        host: host,
        get code() {
            return string(get('code'), 'container code', exports.namePattern);
        },
        get tag() {
            return string(get('tag'), 'image tag', exports.tagPattern);
        },
        get release() {
            return get('release');
        },
        get strategy() {
            return string(get('as') ?? defaults_json_1.default.as, 'strategy', /^(image|source|registry)$/);
        },
        get image() {
            return section('image');
        },
        get container() {
            return section('container', defaults_json_1.default.container);
        },
        get build() {
            return section('build');
        },
        get health() {
            return section('health', defaults_json_1.default.health);
        },
        get registry() {
            return section('registry');
        },
        get environment() {
            const file = object(raw.container, 'container');
            return section('environment', { ...defaults_json_1.default.environment, file: file['env-file'] ?? file.envFile });
        },
        get site() {
            return section('public', defaults_json_1.default.public);
        },
        get access() {
            return section('access', defaults_json_1.default.access);
        },
        get proxies() {
            const items = raw.proxy ?? {};
            return (Array.isArray(items) ? items : [items]).map((p) => object(expand(p, 'proxy'), 'proxy'));
        },
        get certbot() {
            return section('certbot', defaults_json_1.default.certbot);
        },
        get ssl() {
            return section('ssl', defaults_json_1.default.ssl);
        },
    };
}
function flags(options) {
    const args = [];
    for (const [key, values] of Object.entries(options)) {
        check(/^[A-Za-z][\w-]*$/.test(key), 'Invalid option name');
        const flag = (key.length === 1 ? '-' : '--') + key;
        for (const value of Array.isArray(values) ? values : [values]) {
            if (value === true)
                args.push(flag);
            else if (value !== false && value !== undefined) {
                check((typeof value === 'string' || typeof value === 'number') && !String(value).includes('\0'), `Invalid ${flag}`);
                args.push(flag, String(value));
            }
        }
    }
    return args;
}
