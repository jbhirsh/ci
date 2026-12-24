// Which listed request a browser request is, and what may go with it. Pure. Inputs are untrusted;
// nothing throws. A match needs origin and exact path (no query). A listed method or GraphQL
// operation name, server-read, must match too. App headers go only to that origin.

/** A request as the settings list it. */
export interface Listed {
  path: string;
  method?: string;
  operation?: string;
}

/** A request as the browser makes it. */
export interface Seen {
  url: string;
  method: string;
  body: string | null;
}

/** The URL, or null when it isn't one. */
function parse(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

/**
 * Whether `url` is on the deployment's own origin (scheme, host and port):
 * `target` is the deployment's URL.
 */
export function sameOrigin(url: string, target: string): boolean {
  // Origins compare as the URL standard writes them: `https://app.example:443` matches,
  // `https://app.example.evil` and `http://` don't. No browser request carries the bypass secret
  // (web/drive.ts sets a cookie).
  const a = parse(url);
  const b = parse(target);
  return a !== null && b !== null && a.origin !== 'null' && a.origin === b.origin;
}

/** The first operation's name in a GraphQL document, if it names one. */
const OPERATION = /\b(?:query|mutation|subscription)\s+([_A-Za-z][_0-9A-Za-z]*)/;

/** The GraphQL operation name a request asks for, or null. */
export function operationOf(url: string, body: string | null): string | null {
  let name: unknown;
  let query: unknown;
  const params = parse(url)?.searchParams;
  if (params?.has('operationName') || params?.has('query')) {
    name = params.get('operationName');
    query = params.get('query');
  } else if (body) {
    try {
      // Anything but an object (an array, a string, null) has neither field.
      // (JSON `null` throws on the reads, and so lands in the catch, as no operation.)
      const json = JSON.parse(body) as Record<string, unknown>;
      name = json.operationName;
      query = json.query;
    } catch {
      // Not JSON: no operation.
    }
  }
  if (typeof name === 'string' && name !== '') return name;
  if (typeof query === 'string') return OPERATION.exec(query)?.[1] ?? null;
  return null;
}

/** Whether a request is the listed one, on the deployment at `target`. */
export function isListed(listed: Listed, seen: Seen, target: string): boolean {
  if (!sameOrigin(seen.url, target)) return false;
  if (listed.method !== undefined && listed.method !== seen.method.toUpperCase()) return false;
  // sameOrigin has read it as a URL already.
  if (new URL(seen.url).pathname !== listed.path) return false;
  return listed.operation === undefined || operationOf(seen.url, seen.body) === listed.operation;
}

/** The first of `list` the request is, or undefined. */
export function findListed<T extends Listed>(list: T[], seen: Seen, target: string): T | undefined {
  return list.find((listed) => isListed(listed, seen, target));
}

/** Whether a request only reads by its method: GET and HEAD always go out. */
export const readsByMethod = (method: string): boolean => ['GET', 'HEAD'].includes(method.toUpperCase());

/**
 * The headers to add to a request: the app's, only on the deployment's own
 * origin; none anywhere else.
 */
export function addedHeaders(url: string, target: string, headers: Record<string, string>): Record<string, string> {
  return sameOrigin(url, target) ? { ...headers } : {};
}

/**
 * Whether a host matches a `hosts` glob: `*` is one or more characters within a label. Case is
 * ignored. `host` has no port.
 */
export function hostMatches(host: string, glob: string): boolean {
  const pattern = glob
    .toLowerCase()
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('[^.]+');
  return new RegExp(`^${pattern}$`).test(host.toLowerCase());
}
