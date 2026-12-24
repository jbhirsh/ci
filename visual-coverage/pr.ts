// The coverage check's side of the `Visual changes` review (ci#317, step 2):
// what a PR adds to the app's coverage, read for the status (visual-review/
// review.ts, which runs with the Actions token and runs none of the PR's code).
//
// It reads, as data only: the PR's shots (their sidecars, the crawl's list of
// what the app offers) against main's, the app's `visual-coverage.json` at the
// PR's head and at its base, the PR's files, its description and its GIF
// scenarios' source. delta.ts says what the head added; gif-check.ts what a
// PR that adds a feature or motion is missing; gate.ts what the status says.

import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pages } from '../lib/github.ts';
import { appRoot } from '../lib/app.ts';
import { delta } from './delta.ts';
import { coverageGate, exceptionsBoxOf } from './gate.ts';
import { verdictOf } from './gif-check.ts';
import { commentOnly } from '../comment-only/code.ts';
import { typescriptFor } from '../comment-only/git.ts';
import { readFacts } from './read.ts';
import type { Coverage } from '../visual-review/status.ts';
import type { Api } from '../lib/comment.ts';
import type { PrFacts } from './gif-check.ts';

/** The app's file of reasoned exceptions. */
export const EXCEPTIONS_FILE = 'visual-coverage.json';

/** A repo file at a commit, or null when the commit has no such file. */
function fileAt(api: Api, repo: string, file: string, sha: string): string | null {
  try {
    const got = api('GET', `repos/${repo}/contents/${file}?ref=${sha}`) as { content: string };
    return Buffer.from(got.content, 'base64').toString('utf8');
  } catch (error) {
    if (/HTTP 404/.test(String((error as Error).message))) return null;
    throw error;
  }
}

/** The exceptions file at a commit, written to a folder of its own, or undefined when there is none. */
function exceptionsAt(api: Api, repo: string, sha: string): string | undefined {
  const text = fileAt(api, repo, EXCEPTIONS_FILE, sha);
  if (text === null) return undefined;
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'exceptions-')), EXCEPTIONS_FILE);
  writeFileSync(file, text);
  return file;
}

export interface PrCoverageInput {
  api: Api;
  repo: string;
  number: number;
  /** the head's commit */
  head: string;
  /** the commit the PR's shots are compared with */
  base: string;
  /** the description as the owner sees it now */
  body: string;
  /** the PR's collected shots */
  mine: string;
  /** the base's collected shots, or null when there are none to compare with */
  before: string | null;
  root?: string;
}

/**
 * What the coverage check asks of a PR, or undefined when it asks nothing.
 */
export function prCoverage(i: PrCoverageInput): Coverage | undefined {
  const headFacts = readFacts(i.mine, exceptionsAt(i.api, i.repo, i.head));
  const baseFacts = i.before ? readFacts(i.before, exceptionsAt(i.api, i.repo, i.base)) : null;
  const diff = delta(headFacts, baseFacts);
  const files = pages(i.api, `repos/${i.repo}/pulls/${i.number}/files`) as PrFacts['files'];
  const verdict = verdictOf(
    {
      files,
      body: i.body,
      newKeys: diff.newKeys,
      source: (file) => fileAt(i.api, i.repo, file, i.head) ?? '',
      sameCode: (file) => {
        const [was, is] = [fileAt(i.api, i.repo, file, i.base), fileAt(i.api, i.repo, file, i.head)];
        // This repo's TypeScript only: this review runs none of the PR's code.
        return was !== null && is !== null && commentOnly(typescriptFor(), file, was, is);
      },
    },
    i.root ?? appRoot(),
  );
  return coverageGate(verdict, diff, exceptionsBoxOf(i.body));
}
