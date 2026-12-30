// The exceptions a PR adds: its test files at its head, against the merge base. No checkout, and
// none of the PR's code runs. A few files are read through the API, many with git (fetch.ts).

import type { Api } from '../lib/comment.ts';
import { pages } from '../lib/github.ts';
import { added, exceptionsIn, isIntegrationFile, isTestFile } from './exceptions.ts';
import type { Exception } from './exceptions.ts';
import { texts } from './fetch.ts';
import type { Want } from './fetch.ts';
import { must } from '../lib/must.ts';

type File = { filename: string; previous_filename?: string; status: string; sha: string; patch?: string };

/**
 * Whether a file's change may have taken an exception away. Its patch shows each removed comment.
 * GitHub gives no patch for a large change or a bare rename.
 */
const mayHaveExcused = (f: File) => f.patch === undefined || f.patch.includes('slow-test');

function textOf(blob: unknown) {
  return Buffer.from(String((blob as { content?: string }).content ?? ''), 'base64').toString('utf8');
}

/** A file's text at `ref`. The contents answer holds none over 1 MB, so the blob is read by its sha. */
function textAt(api: Api, repo: string, file: string, ref: string) {
  const at = api(
    'GET',
    `repos/${repo}/contents/${encodeURI(file).replace(/#/g, '%23').replace(/\?/g, '%3F')}?ref=${ref}`,
  );
  const { sha, content } = at as { sha: string; content?: string };
  return content ? textOf(at) : textOf(api('GET', `repos/${repo}/git/blobs/${sha}`));
}

/** Up to this many files, each is one API request. */
export const FEW = 10;

/** Reads many files at once. */
export type Many = (repo: string, wants: readonly Want[]) => string[];

/**
 * Each file's text: more than FEW are read together. When that fails, each is read through the
 * API, as before, so the check still answers.
 */
function textsOf<T>(repo: string, files: T[], many: Many, want: (file: T) => Want, one: (file: T) => string) {
  if (files.length > FEW) {
    try {
      return many(repo, files.map(want));
    } catch (error) {
      console.log(
        `::warning::test-limits: git couldn't read the files, so the API does: ${String(error).replace(/\s+/g, ' ')}`,
      );
    }
  }
  return files.map(one);
}

/**
 * The exceptions PR `number` adds or rewords, in the order of its files.
 */
export function newExceptions(api: Api, repo: string, number: number, many: Many = texts): Exception[] {
  const tooMany = () => {
    throw new Error('this PR changes more files than GitHub lists, so its slow tests cannot be read: split it');
  };
  const tests = (pages(api, `repos/${repo}/pulls/${number}/files`, undefined, tooMany) as File[]).filter(
    (f) => isTestFile(f.filename) || isTestFile(f.previous_filename ?? ''),
  );
  // Every changed test file is read at the head. A title edited far below its comment leaves the
  // mark out of the patch.
  const here = tests.filter(
    (file) => file.status !== 'removed' && isTestFile(file.filename) && !isIntegrationFile(file.filename),
  );
  const found = textsOf(
    repo,
    here,
    many,
    ({ sha }) => ({ sha }),
    (file) => textOf(api('GET', `repos/${repo}/git/blobs/${file.sha}`)),
  );
  const excusedIn = new Map(here.map((file, i) => [file, exceptionsIn(must(found[i]))]));
  const read = tests.map((file) => ({ file, excused: excusedIn.get(file) ?? [] }));
  const head = read.flatMap((r) => r.excused);
  // nothing excused at the head: the base has nothing to take away from
  if (head.length === 0) return [];
  const pull = api('GET', `repos/${repo}/pulls/${number}`) as { base: { sha: string }; head: { sha: string } };
  const compare = api('GET', `repos/${repo}/compare/${pull.base.sha}...${pull.head.sha}?per_page=1`);
  const from = (compare as { merge_base_commit: { sha: string } }).merge_base_commit.sha;
  const before = read
    .filter(({ file, excused }) => file.status !== 'added' && (excused.length > 0 || mayHaveExcused(file)))
    .map(({ file }) => file.previous_filename ?? file.filename);
  const base = textsOf(
    repo,
    before,
    many,
    (path) => ({ commit: from, path }),
    (path) => textAt(api, repo, path, from),
  ).flatMap((text) => exceptionsIn(text));
  return added(base, head);
}
