// An app's settings for the probe: the `probe` key of its `.github/ci.json`
// (lib/app.ts). With no key, the app doesn't use the probe. Read at the
// boundary: everything after trusts what parseSettings returns.
//
//   pages        the pages to load, at least one: { path, expect }, `path`
//                from the deployment's root ("/", with no query string),
//                `expect` the names of the requests (below) the page must
//                make, each once. Each is loaded
//                1 + `repeats` times, each time in a fresh browser context.
//   requests     the requests to time, at least one: { name, path, method,
//                operation }. `name` is the row's name in the results
//                ("games"); `path` the exact path, with no query string;
//                `method` (any when absent) and `operation`, the GraphQL
//                operation name (from the query string or the JSON body),
//                narrow it. Only a request a page `expect`s is waited for
//                and timed: one it doesn't make within `timeout`, or
//                answers with no `Server-Timing` entry with a `dur`, fails
//                the probe. A request listed here but expected by no page
//                is never timed: it only gives the cold note its name when
//                its response carries the cold flag, and fails the probe
//                when it's a write that's aborted (`reads` below).
//   reads        non-GET requests that only read, sent in both
//                environments: { method, path, operation }. Every other
//                non-GET, non-HEAD request to the deployment is aborted
//                before it leaves the browser, and noted.
//   previewSafe  writes safe to repeat on a preview, sent only there: the
//                same shape. Never sent to production.
//   cold         the `Server-Timing` entry that marks an instance's first
//                request ("cold"). Only a response carrying it gives cold
//                rows; nothing else is taken as cold.
//   repeats      the warm loads after the first (5, from 1 to 20). The
//                warm column is their median.
//   hosts        globs of the hosts the bypass secret may go to
//                (`*.vercel.app`; `*` within one label). None by default:
//                a secret given for a host none matches fails at once.
//   headers      non-secret headers added to the browser's requests to the
//                deployment's own origin, as a name-to-value map
//                ({ "x-synthetic": "probe" }). A request the deployment
//                redirects to another origin takes them along (Playwright
//                carries a route's headers along redirects), so they must
//                never be secret.
//   timeout      each wait's hang limit, in seconds (90, a cold start's
//                limit in BoardGames' smoke test). Only ever a hang limit:
//                the probe moves on when the event it waits for happens.
//   coldFirst    the name of one request (from `requests`, and one the
//                first page `expect`s) to catch cold: on the first page's
//                first load, every other same-origin fetch, XHR or
//                EventSource request is held until that request's wait
//                ends, so it is the first API call to reach the
//                deployment, and a fresh instance serves it first (web/
//                drive.ts). The held requests are left out of that load.
//                None by default: nothing is held. Two traps: the named
//                request must not itself wait on another API response
//                (that one is held, so it would wait the hang limit); and
//                an app whose root its function serves, rather than a
//                static file, loses the cold start to the bypass cookie's
//                request, which is sent before the page.

//
// The node driver's settings are a key of their own, `probe-node`
// (node/run.ts); with no key, the app doesn't use it:
//
//   entry        the built server module to start, relative to the checkout
//                (".vercel/output/functions/api/graphql.func/api/graphql.js"),
//                inside it: no `..`, not absolute. Its default export
//                handles a Node request, `(req, res)`. The app builds it
//                before the driver runs; the driver only loads it.
//   request      the one request each fresh process serves: { name, path,
//                headers }. `name` is the rows' name ("Games"), as the
//                web probe names it; `path` the path from the root, a query
//                string allowed ("/api/graphql?operationName=Games…");
//                `headers` a name-to-value map, none by default. It is
//                sent as a GET.
//   env          the names of the environment variables the child may see,
//                taken from the step's environment ([], the default: only
//                PATH and HOME). Nothing else from the job reaches it, so
//                no secret or real database does by accident.
//                NODE_COMPILE_CACHE is refused: a compile cache shared
//                between the runs would make every run after the first
//                warmer than a cold start. So is NODE_OPTIONS, which can
//                preload code (--require, --import) or change the
//                profiler's and the heap's flags.
//   cold         the `Server-Timing` entry that marks a cold start
//                ("cold"), which every run must carry, as each is a fresh
//                process.
//   timeout      each run's hang limit, in seconds (90): only ever a hang
//                limit, as a run ends with the process's exit.

import { appSettings, SETTINGS_FILE } from '../lib/app.ts';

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
  pages: PageSpec[];
  requests: RequestSpec[];
  reads: SendSpec[];
  previewSafe: SendSpec[];
  cold: string;
  repeats: number;
  hosts: string[];
  headers: Record<string, string>;
  /** Seconds. */
  timeout: number;
  /** The request to catch cold; none when absent. */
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
 * A path from the root, with no query string, fragment, space or
 * backslash, and not starting `//`: `//evil.example/` and `/\evil.example`
 * would resolve to another origin.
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
  if (unknown !== undefined)
    throw fail(name, key)(`has "${unknown}", which isn't one of ${keys.join(', ')}`);
}

/** Headers: header names to one-line values. */
function headerMap(name: string, value: unknown, key?: string): Record<string, string> {
  if (value === undefined) return {};
  if (
    !isObject(value) ||
    !Object.entries(value).every(
      ([header, v]) => TOKEN.test(header) && typeof v === 'string' && HEADER_VALUE.test(v),
    )
  ) {
    throw fail(name, key)('must map header names to one-line values');
  }
  return value as Record<string, string>;
}

/** A hang limit in seconds, above 0 and at most 600: 90 by default. */
function hangLimit(value: unknown, key?: string): number {
  if (value === undefined) return 90;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 600) {
    throw fail('timeout', key)('must be a number of seconds above 0, at most 600');
  }
  return value;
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
      spec.operation = text(
        `${at}.operation`,
        item.operation,
        OPERATION,
        'a GraphQL operation name',
      );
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
    const again = expect.find((name, i) => expect.indexOf(name) !== i);
    if (again !== undefined) throw fail(`${at}.expect`)(`names "${again}" twice`);
    return { path, expect: expect as string[] };
  });

  const reads = list('reads', raw.reads, false, sendSpec);
  const previewSafe = list('previewSafe', raw.previewSafe, false, sendSpec);

  const cold =
    raw.cold === undefined ? 'cold' : text('cold', raw.cold, TOKEN, 'a Server-Timing entry name');

  let repeats = 5;
  if (raw.repeats !== undefined) {
    if (
      typeof raw.repeats !== 'number' ||
      !Number.isInteger(raw.repeats) ||
      raw.repeats < 1 ||
      raw.repeats > 20
    ) {
      throw fail('repeats')('must be a whole number from 1 to 20');
    }
    repeats = raw.repeats;
  }

  let hosts: string[] = [];
  if (raw.hosts !== undefined) {
    if (
      !Array.isArray(raw.hosts) ||
      !raw.hosts.every((h) => typeof h === 'string' && HOST_GLOB.test(h))
    ) {
      throw fail('hosts')('must be a list of host globs, such as *.vercel.app');
    }
    hosts = raw.hosts;
  }

  const headers = headerMap('headers', raw.headers);
  const timeout = hangLimit(raw.timeout);

  let coldFirst: string | undefined;
  if (raw.coldFirst !== undefined) {
    if (typeof raw.coldFirst !== 'string' || !names.includes(raw.coldFirst)) {
      throw fail('coldFirst')('must be a name from probe.requests');
    }
    if (!pages[0].expect.includes(raw.coldFirst)) {
      throw fail('coldFirst')('must be a request probe.pages[0].expect lists');
    }
    coldFirst = raw.coldFirst;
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
  entry: string;
  request: { name: string; path: string; headers: Record<string, string> };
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
    if (
      !Array.isArray(raw.env) ||
      !raw.env.every((n) => typeof n === 'string' && ENV_NAME.test(n))
    ) {
      throw fail('env', key)('must be a list of environment variable names');
    }
    const refused = REFUSED_ENV.find((name) => (raw.env as string[]).includes(name));
    if (refused !== undefined) {
      throw fail('env', key)(`must not name ${refused}: ${REFUSED_WHY[refused]}`);
    }
    env = raw.env as string[];
  }
  const cold =
    raw.cold === undefined
      ? 'cold'
      : text('cold', raw.cold, TOKEN, 'a Server-Timing entry name', key);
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
