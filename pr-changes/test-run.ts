// What the tests of run share.

import type { Api } from '../lib/comment.ts';
import type { Io } from './run.ts';

export const REPO = 'jbhirsh/app';

export const A = 'a'.repeat(40);

export const B = 'b'.repeat(40);

const C = 'c'.repeat(40);

export const D = 'd'.repeat(40);

export const SLOT = '<!-- pr-changes:change:1 -->\n<!-- /pr-changes:change:1 -->';

export const routes = {
  [`GET repos/${REPO}/issues/5`]: { body: `## Changes\n\n${SLOT}\n` },
  [`GET repos/${REPO}/pulls/5`]: {
    head: { ref: 'feature/a', repo: { full_name: REPO } },
    labels: [],
  },
  [`GET repos/${REPO}/pulls/5/commits?per_page=100&page=1`]: [
    { sha: A, commit: { message: 'Add a\n\nbody' }, parents: [1], author: { login: 'jbhirsh' } },
    {
      sha: B,
      commit: { message: 'Refresh baselines' },
      parents: [1],
      author: { login: 'app[bot]' },
    },
    { sha: C, commit: { message: 'Merge main' }, parents: [1, 2], author: { login: 'jbhirsh' } },
    {
      sha: D,
      commit: { message: 'Bot, no author' },
      parents: [1],
      author: null,
      committer: { login: 'x[bot]' },
    },
  ],
  [`GET repos/${REPO}/commits/${A}?per_page=100&page=1`]: {
    files: [{ filename: 'src/a.ts', additions: 3, deletions: 1 }],
  },
  [`PATCH repos/${REPO}/issues/5`]: {},
};

export function fakeApi(routes: Record<string, unknown>) {
  const calls: { method: string; route: string; body?: unknown; token?: string }[] = [];
  const api: Api = (method, route, body, options) => {
    calls.push({
      method,
      route,
      body,
      ...(options?.token === undefined ? {} : { token: options.token }),
    });
    const key = `${method} ${route}`;
    if (!(key in routes)) throw new Error(`unexpected ${key}`);
    return routes[key];
  };
  return { api, calls };
}

/**
 * The link a picture gets when "uploaded": made from its hash alone, in
 * GitHub's attachment form.
 */
export const linkFor = (sha: string) =>
  `https://github.com/user-attachments/assets/${sha.slice(0, 8)}-0000-0000-0000-${sha.slice(8, 20)}`;

/**
 * An io over an in-memory description, with an upload that, like gh's `--attach`, rewrites each
 * `](./file)` to a link.
 */
export function fakeIo({
  body,
  files = [[['src/a.ts', 3, 1]]],
  verify = () => true,
  upload = true,
  ownEdit = false,
  rewrite,
  fail = false,
}: {
  body: string;
  files?: [string, number, number][][];
  verify?: (link: string, sha: string) => boolean;
  upload?: boolean;
  ownEdit?: boolean;
  rewrite?: (file: string) => string | null;
  fail?: boolean;
}) {
  const state = {
    body,
    writes: [] as string[],
    uploads: [] as string[][],
    log: [] as string[],
    verified: [] as string[],
  };
  const commits = files.map((fs, i) => ({
    sha: `${i}`.repeat(40),
    subject: `Change ${i + 1}`,
    files: fs.map(([path, added, removed]) => ({ path, added, removed })),
  }));
  const io: Io = {
    body: () => state.body,
    write: (b) => {
      state.writes.push(b);
      state.body = b;
    },
    commits: () => commits,
    verify: (link, sha) => {
      state.verified.push(link);
      return Promise.resolve(verify(link, sha));
    },
    upload: upload
      ? (list, staged) => {
          if (fail) throw new Error('gh failed');
          state.uploads.push(list.map((f) => f.file));
          const after = staged.replace(/\]\(\.\/([0-9a-f]{64}-\d+\.svg)\)/g, (m: string, file: string) => {
            const link = rewrite ? rewrite(file) : linkFor(file.slice(0, 64));
            return link === null ? m : `](${link})`;
          });
          // gh overwrites the description with what it was given, and what it
          // returns is the description as it then is.
          state.body = after;
          return state.body;
        }
      : null,
    ownEdit,
    log: (line) => state.log.push(line),
  };
  return { io, state };
}
export const WHERE = { repo: REPO, number: 5 };
export const DESC = `## Changes\n\n${SLOT}\n`;
