// What the unit and integration tests of describe share.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { shIn } from './describe.ts';
import type { Api } from '../lib/comment.ts';

// Tests that run git must not inherit the hooks' GIT_* variables.
export const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))) as Record<
  string,
  string
>;

/** The commit a checkout is on, read from its files as `git rev-parse HEAD` would. */
export const head = (work: string) => {
  const at = (file: string) => readFileSync(path.join(work, '.git', file), 'utf8').trim();
  return at(at('HEAD').replace('ref: ', ''));
};

/** `git` and `gh` in a checkout, without the hooks' GIT_* variables. */
export const at = (work: string) => shIn(work, env);

/** A GitHub that has the given PR for the branch, or none. */
export const github = (pull: { number: number; head: string } | null): Api => {
  return (_method, route) => {
    if (route.includes('/timeline')) return [];
    if (route.includes('/pulls?')) {
      return pull
        ? [
            {
              number: pull.number,
              base: { ref: 'main' },
              head: { sha: pull.head },
              user: { login: 'jbhirsh' },
            },
          ]
        : [];
    }
    if (route.includes('/issues?')) return [{ number: 41 }];
    if (route === 'repos/o/r') return { default_branch: 'main' };
    throw new Error(`unexpected ${route}`);
  };
};

export const BODY = [
  '## Goal',
  '',
  '- Make a thing. Closes #1.',
  '',
  '**Example:** none, a sample.',
  '',
  '## Changes',
  '',
  '<!-- pr-changes:change:1 -->',
  '<!-- /pr-changes:change:1 -->',
  '',
  '- Why it matters.',
  '',
  '## Checklist',
  '',
  'Nothing to do.',
  '',
  '<!-- pr-changes:revisions -->',
  '<!-- /pr-changes:revisions -->',
  '',
].join('\n');

/** The Revisions block of a description, as a PR with these revisions (newest first) has it. */
export const block = (...revisions: { sha: string; rows?: string[] }[]) =>
  `<!-- pr-changes:revisions -->\n## Revisions\n\n${revisions
    .map(
      ({ sha, rows = ['| x | y |'] }, i) =>
        `<details${i === 0 ? ' open' : ''}>\n<summary>${
          i === 0
            ? `<b>👉 <a href="https://github.com/o/r/commit/${sha}"><code>${sha.slice(0, 7)}</code></a></b> (current)`
            : `<a href="https://github.com/o/r/commit/${sha}"><code>${sha.slice(0, 7)}</code></a>`
        } · Opened</summary>\n\n| What changed | Why |\n| --- | --- |\n${rows.join('\n')}\n\n</details>`,
    )
    .join('\n\n')}\n<!-- /pr-changes:revisions -->`;
