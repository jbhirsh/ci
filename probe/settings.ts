// An app's probe settings: the `probe` key of its `.github/ci.json` (lib/app.ts). No key means the
// app doesn't use the probe. Read at the boundary: everything after trusts parseSettings.
//
// The node driver has its own key, `probe-node` (node/run.ts).

import { appSettings, SETTINGS_FILE } from '../lib/app.ts';
import { must } from '../lib/must.ts';

export interface RequestSpec {
  name: string;
  path: string;
  method?: string;
  operation?: string;
}

export interface SendSpec {
  method: string;
  path: string;
  operation?: string;
}

export interface PageSpec {
  path: string;
  expect: string[];
}

export interface ProbeSettings {
  /**
   * At least one page; `expect` names the requests it must make, each once. Each loads 1 + `repeats`
   * times in fresh contexts.
   */
  pages: PageSpec[];
  /**
   * The requests to time (`path` exact, no query). Only an expected one is timed; a missing answer
   * or `dur` fails. An unexpected one only names the cold note, and fails if aborted as a write.
   */
  requests: RequestSpec[];
  /** Read-only non-GETs, sent in both environments. Unlisted writes are aborted and noted. */
  reads: SendSpec[];
  /** Writes safe to repeat, sent only on a preview, never production. */
  previewSafe: SendSpec[];
  /** The `Server-Timing` entry marking an instance's first request; only it makes a response's rows cold. */
  cold: string;
  /** Warm loads after the first (5; 1 to 20); the warm column is their median. */
  repeats: number;
  /** Host globs the bypass secret may go to. None by default: a secret then fails at once. */
  hosts: string[];
  /**
   * Added to requests to the deployment's origin. Redirects carry them to other origins, so they
   * must never be secret.
   */
  headers: Record<string, string>;
  /** Seconds. */
  timeout: number;
  /**
   * A first-page request to catch cold (none when absent). Other same-origin calls are held on load
   * 1 (web/drive.ts). It mustn't await another API response. A function-served root loses cold to
   * the cookie request.
   */
  coldFirst?: string;
}

const KEYS = [
  'pages',
  'requests',
  'reads',
  'previewSafe',
  'cold',
  'repeats',
  'hosts',
  'headers',
  'timeout',
  'coldFirst',
];

const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const NAME = /^[A-Za-z0-9][\w-]*$/;
const METHOD = /^[A-Z]+$/;
const OPERATION = /^[_A-Za-z][_0-9A-Za-z]*$/;
/**
 * A path from the root, no query, fragment, space or backslash, not `//`: `//evil.example/` and
 * `/\evil.example` resolve elsewhere.
 */
const PATH = /^\/(?![/\\])[^\s?#\\]*$/;
/** A host glob: DNS characters and `*`. */
const HOST_GLOB = /^[A-Za-z0-9*]([A-Za-z0-9*.-]*[A-Za-z0-9*])?$/;
/** A header value: visible characters and spaces, nothing that ends a line. */
const HEADER_VALUE = /^[\t\x20-\x7e]*$/;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** An error naming the setting: `.github/ci.json: <key>.<name> …`. */
const fail =
  (name: string, key = 'probe') =>
  (problem: string) =>
    new Error(`${SETTINGS_FILE}: ${key}${name ? `.${name}` : ''} ${problem}`);

function text(name: string, value: unknown, shape: RegExp, what: string, key?: string): string {
  if (typeof value !== 'string' || !shape.test(value)) throw fail(name, key)(`must be ${what}`);
  return value;
}

function onlyKeys(name: string, item: Record<string, unknown>, keys: string[], key?: string): void {
  const unknown = Object.keys(item).find((k) => !keys.includes(k));
  if (unknown !== undefined) throw fail(name, key)(`has "${unknown}", which isn't one of ${keys.join(', ')}`);
}

/** Headers: header names to one-line values. */
function headerMap(name: string, value: unknown, key?: string): Record<string, string> {
  if (value === undefined) return {};
  if (
    !isObject(value) ||
    !Object.entries(value).every(([header, v]) => TOKEN.test(header) && typeof v === 'string' && HEADER_VALUE.test(v))
  ) {
    throw fail(name, key)('must map header names to one-line values');
  }
  return value as Record<string, string>;
}

/** A hang limit in seconds, above 0 and at most 600: 90 by default. */
function hangLimit(value: unknown, key?: string): number {
  if (value === undefined) return 90;
  if (!Number.isFinite(value) || (value as number) <= 0 || (value as number) > 600) {
    throw fail('timeout', key)('must be a number of seconds above 0, at most 600');
  }
  return value as number;
}

/**
 * A list of objects, each read by `read`; at least one when `required`.
 */
function list<T>(
  name: string,
  value: unknown,
  required: boolean,
  read: (item: Record<string, unknown>, at: string) => T,
): T[] {
  if (value === undefined && !required) return [];
  if (!Array.isArray(value) || (required && value.length === 0)) {
    throw fail(name)(`must be a list${required ? ' of at least one' : ''}`);
  }
  return value.map((item, i) => {
    const at = `${name}[${i}]`;
    if (!isObject(item)) throw fail(at)('must be an object');
    return read(item, at);
  });
}

function sendSpec(item: Record<string, unknown>, at: string): SendSpec {
  onlyKeys(at, item, ['method', 'path', 'operation']);
  const method = text(`${at}.method`, item.method, METHOD, 'an HTTP method in capitals');
  if (method === 'GET' || method === 'HEAD') {
    throw fail(`${at}.method`)('must not be GET or HEAD, which are always sent');
  }
  return {
    method,
    path: text(`${at}.path`, item.path, PATH, 'a path from the root, such as /api/graphql'),
    ...(item.operation === undefined
      ? {}
      : {
          operation: text(`${at}.operation`, item.operation, OPERATION, 'a GraphQL operation name'),
        }),
  };
}

/**
 * The probe's settings, checked: throws an Error naming the setting
 * (`.github/ci.json: probe.<setting> …`) at the first that's wrong. `raw`
 * is the `probe` key's value.
 */
export function parseSettings(raw: unknown): ProbeSettings {
  if (!isObject(raw)) throw new Error(`${SETTINGS_FILE}: probe must be an object`);
  onlyKeys('', raw, KEYS);

  const requests = list('requests', raw.requests, true, (item, at) => {
    onlyKeys(at, item, ['name', 'path', 'method', 'operation']);
    const spec: RequestSpec = {
      name: text(`${at}.name`, item.name, NAME, 'a name of letters, digits, _ and -'),
      path: text(`${at}.path`, item.path, PATH, 'a path from the root, such as /api/graphql'),
    };
    if (item.method !== undefined) {
      spec.method = text(`${at}.method`, item.method, METHOD, 'an HTTP method in capitals');
    }
    if (item.operation !== undefined) {
      spec.operation = text(`${at}.operation`, item.operation, OPERATION, 'a GraphQL operation name');
    }
    return spec;
  });
  const names = requests.map((r) => r.name);
  const twice = names.find((name, i) => names.indexOf(name) !== i);
  if (twice !== undefined) throw fail('requests')(`names "${twice}" twice`);

  const pages = list('pages', raw.pages, true, (item, at) => {
    onlyKeys(at, item, ['path', 'expect']);
    const path = text(`${at}.path`, item.path, PATH, 'a path from the root, such as /');
    const expect = item.expect;
    if (
      !Array.isArray(expect) ||
      expect.length === 0 ||
      !expect.every((name) => typeof name === 'string' && names.includes(name))
    ) {
      throw fail(`${at}.expect`)('must list at least one name from probe.requests');
    }
    const listed = expect as string[];
    const again = listed.find((name, i) => listed.indexOf(name) !== i);
    if (again !== undefined) throw fail(`${at}.expect`)(`names "${again}" twice`);
    return { path, expect: listed };
  });

  const reads = list('reads', raw.reads, false, sendSpec);
  const previewSafe = list('previewSafe', raw.previewSafe, false, sendSpec);

  const cold = raw.cold === undefined ? 'cold' : text('cold', raw.cold, TOKEN, 'a Server-Timing entry name');

  let repeats = 5;
  if (raw.repeats !== undefined) {
    if (!Number.isInteger(raw.repeats) || (raw.repeats as number) < 1 || (raw.repeats as number) > 20) {
      throw fail('repeats')('must be a whole number from 1 to 20');
    }
    repeats = raw.repeats as number;
  }

  let hosts: string[] = [];
  if (raw.hosts !== undefined) {
    if (!Array.isArray(raw.hosts) || !raw.hosts.every((h): h is string => typeof h === 'string' && HOST_GLOB.test(h))) {
      throw fail('hosts')('must be a list of host globs, such as *.vercel.app');
    }
    hosts = raw.hosts;
  }

  const headers = headerMap('headers', raw.headers);
  const timeout = hangLimit(raw.timeout);

  let coldFirst: string | undefined;
  if (raw.coldFirst !== undefined) {
    const wanted = raw.coldFirst as string;
    if (!names.includes(wanted)) throw fail('coldFirst')('must be a name from probe.requests');
    if (!must(pages[0]).expect.includes(wanted)) {
      throw fail('coldFirst')('must be a request probe.pages[0].expect lists');
    }
    coldFirst = wanted;
  }

  return {
    pages,
    requests,
    reads,
    previewSafe,
    cold,
    repeats,
    hosts,
    headers,
    timeout,
    ...(coldFirst === undefined ? {} : { coldFirst }),
  };
}

/**
 * The app's probe settings, or null when its `.github/ci.json` has no
 * `probe` key.
 *
 */
export function loadSettings(root: string): ProbeSettings | null {
  const raw = appSettings(root).probe;
  return raw === undefined ? null : parseSettings(raw);
}

/** The node driver's settings: the `probe-node` key. */
export interface NodeSettings {
  /**
   * The built server module, inside the checkout (no `..`, not absolute). Its default export handles
   * `(req, res)`; the app builds it first.
   */
  entry: string;
  /** The one GET each fresh process serves; `path` may have a query string. */
  request: { name: string; path: string; headers: Record<string, string> };
  /**
   * Variable names the child may see besides PATH and HOME. NODE_COMPILE_CACHE (warms later runs)
   * and NODE_OPTIONS (preloads code, changes flags) are refused.
   */
  env: string[];
  cold: string;
  /** Seconds. */
  timeout: number;
}

/** The node driver's key in `.github/ci.json`. */
export const NODE_KEY = 'probe-node';

/**
 * A relative path inside the checkout: `/`-separated, with no empty, `.`
 * or `..` segment, no backslash and no control character.
 */
const RELATIVE = /^(?:(?!\.\.?\/)[^/\\\p{Cc}]+\/)*(?!\.\.?$)[^/\\\p{Cc}]+$/u;
/** A request's path from the root: a query string allowed, no fragment. */
const REQUEST_PATH = /^\/(?![/\\])[^\s#\\]*$/;
/** An environment variable's name. */
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** The names `env` may not pass on, and why. */
const REFUSED_WHY: Record<string, string> = {
  NODE_COMPILE_CACHE: 'a cache shared between the runs makes them warm',
  NODE_OPTIONS: "it can preload code or change the profiler's and the heap's flags",
};
const REFUSED_ENV = Object.keys(REFUSED_WHY);

/**
 * The node driver's settings, checked: throws an Error naming the setting
 * (`.github/ci.json: probe-node.<setting> …`) at the first that's wrong.
 * `raw` is the `probe-node` key's value.
 */
export function parseNodeSettings(raw: unknown): NodeSettings {
  const key = NODE_KEY;
  if (!isObject(raw)) throw new Error(`${SETTINGS_FILE}: ${key} must be an object`);
  onlyKeys('', raw, ['entry', 'request', 'env', 'cold', 'timeout'], key);
  const entry = text(
    'entry',
    raw.entry,
    RELATIVE,
    'a path inside the checkout, such as .vercel/output/functions/api/graphql.func/api/graphql.js',
    key,
  );
  if (!isObject(raw.request)) throw fail('request', key)('must be an object');
  onlyKeys('request', raw.request, ['name', 'path', 'headers'], key);
  const request = {
    name: text('request.name', raw.request.name, NAME, 'a name of letters, digits, _ and -', key),
    path: text(
      'request.path',
      raw.request.path,
      REQUEST_PATH,
      'a path from the root, such as /api/graphql?operationName=Games',
      key,
    ),
    headers: headerMap('request.headers', raw.request.headers, key),
  };
  let env: string[] = [];
  if (raw.env !== undefined) {
    if (!Array.isArray(raw.env) || !raw.env.every((n) => typeof n === 'string' && ENV_NAME.test(n))) {
      throw fail('env', key)('must be a list of environment variable names');
    }
    const refused = REFUSED_ENV.find((name) => (raw.env as string[]).includes(name));
    if (refused !== undefined) {
      throw fail('env', key)(`must not name ${refused}: ${REFUSED_WHY[refused]}`);
    }
    env = raw.env as string[];
  }
  const cold = raw.cold === undefined ? 'cold' : text('cold', raw.cold, TOKEN, 'a Server-Timing entry name', key);
  return { entry, request, env, cold, timeout: hangLimit(raw.timeout, key) };
}

/**
 * The app's node driver settings, or null when its `.github/ci.json` has
 * no `probe-node` key.
 */
export function loadNodeSettings(root: string): NodeSettings | null {
  const raw = appSettings(root)[NODE_KEY];
  return raw === undefined ? null : parseNodeSettings(raw);
}
