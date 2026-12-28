// What the unit and integration tests of run share.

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
