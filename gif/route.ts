// Serves a `gif.page` build to a recording with no server: the context routes
// http://gif.test to the folder. `.test` is reserved, so no browser forces
// HTTPS, as `.page` would (HSTS). Other origins are aborted, though a
// scenario's page.route wins.

import { readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import type { BrowserContext } from 'playwright';

/** The origin the built page is served at. */
export const PAGE_ORIGIN = 'http://gif.test';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
};

/**
 * The content type a file is served with, by its extension.
 */
export function contentType(file: string) {
  return TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
}

/** Where a path leads once every symlink on the way is followed, or null. */
function real(file: string) {
  try {
    return realpathSync(file);
  } catch {
    return null;
  }
}

/** The real file a URL path names under `dir`, and if it was a folder. Null if missing or outside. */
export function pageFile(dir: string, pathname: string): { file: string; folder: boolean } | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const top = realpathSync(dir);
  const named = real(path.join(top, decoded));
  const folder = named !== null && statSync(named).isDirectory();
  const file = folder ? real(path.join(named, 'index.html')) : named;
  if (file === null || !statSync(file).isFile()) return null;
  const relative = path.relative(top, file);
  if (path.isAbsolute(relative) || relative.split(path.sep)[0] === '..') return null;
  return { file, folder };
}

// Paths resolving outside the folder (`..`, encoded slashes, symlinks) or missing get 404. Folders serve
// index.html, with a 301 adding the slash, like `vite preview`.

/**
 * Routes PAGE_ORIGIN in `context` to the files under `dir`, and aborts every
 * request to any other origin.
 */
export async function routePage(context: BrowserContext, dir: string) {
  await context.route(
    () => true,
    (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== PAGE_ORIGIN) return route.abort('blockedbyclient');
      const found = pageFile(dir, url.pathname);
      if (!found) {
        return route.fulfill({
          status: 404,
          contentType: 'text/plain; charset=utf-8',
          body: 'Not found',
        });
      }
      if (found.folder && !url.pathname.endsWith('/')) {
        return route.fulfill({
          status: 301,
          headers: { location: `${url.pathname}/${url.search}` },
        });
      }
      return route.fulfill({
        status: 200,
        contentType: contentType(found.file),
        body: readFileSync(found.file),
      });
    },
  );
}
