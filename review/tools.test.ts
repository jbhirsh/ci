import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { fakeFetch } from './fakeFetch.ts';
import { github } from './github.ts';
import {
  REVIEW_MARKER,
  PART_LIMIT,
  SUMMARY_MARKER,
  changedPaths,
  commit,
  diff,
  inlineComment,
  listing,
  log,
  postSummary,
  pr,
  show,
  splitParts,
} from './tools.ts';
import type { Context } from './tools.ts';

let repoDir: string;
let prSha: string;

const git = (args: string[]): string =>
  execFileSync('git', ['-C', repoDir, ...args], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      GIT_AUTHOR_NAME: 'A',
      GIT_AUTHOR_EMAIL: 'a@x',
      GIT_COMMITTER_NAME: 'A',
      GIT_COMMITTER_EMAIL: 'a@x',
    },
  });

beforeAll(() => {
  repoDir = mkdtempSync(path.join(tmpdir(), 'review-tools-'));
  git(['init', '-q', '-b', 'main']);
  mkdirSync(path.join(repoDir, 'src'));
  writeFileSync(path.join(repoDir, 'src', 'a.ts'), 'a\n');
  writeFileSync(path.join(repoDir, 'old.ts'), 'old\n'.repeat(5));
  git(['add', '.']);
  git(['commit', '-q', '-m', 'base']);
  git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);
  writeFileSync(path.join(repoDir, 'src', 'a.ts'), 'a\nb\n');
  git(['mv', 'old.ts', 'new.ts']);
  writeFileSync(path.join(repoDir, '-flag.ts'), 'x\n');
  git(['add', '.']);
  git(['commit', '-q', '-m', 'Change a, move old']);
  prSha = git(['rev-parse', 'HEAD']).trim();
});

const ctx = (
  routes: Record<string, [number, unknown, string?]> = {},
  calls: { url: string; method?: string; body?: string }[] = [],
): Context => ({
  repoDir,
  base: 'main',
  repo: 'o/r',
  pr: '7',
  headSha: prSha,
  api: github('t', fakeFetch(routes, calls)),
});

describe('git tools', () => {
  it('knows the changed paths, rename sources included', () => {
    expect([...changedPaths(ctx())].sort()).toEqual(['-flag.ts', 'new.ts', 'old.ts', 'src/a.ts']);
  });
  it("diffs the whole PR or the files it's given, and nothing it doesn't change", () => {
    expect(diff(ctx(), {}).text).toContain('+b');
    const one = diff(ctx(), { paths: ['src/a.ts'] });
    expect(one.text).toContain('src/a.ts');
    expect(one.text).not.toContain('new.ts');
    expect(diff(ctx(), { paths: ['old.ts', 'new.ts'] }).text).toContain('rename');
    expect(diff(ctx(), { paths: ['README.md'] })).toEqual({
      text: 'not changed by this PR: README.md',
      isError: true,
    });
    expect(diff(ctx(), { paths: ['--output=x'] }).isError).toBe(true);
    expect(diff(ctx(), { paths: 'src/a.ts' }).isError).toBe(true);
  });
  it('gives a long diff in numbered parts, and refuses it whole', () => {
    const big = path.join(repoDir, 'big.ts');
    writeFileSync(big, 'x'.repeat(100).concat('\n').repeat(450));
    git(['add', 'big.ts']);
    git(['commit', '-q', '-m', 'big']);
    try {
      const whole = diff(ctx(), { paths: ['big.ts'] });
      expect(whole.isError).toBe(true);
      expect(whole.text).toMatch(/in 3 parts/);
      const one = diff(ctx(), { paths: ['big.ts'], part: 1 });
      expect(one.text.startsWith('Part 1 of 3 of this diff.\n')).toBe(true);
      expect(Buffer.byteLength(one.text)).toBeLessThan(PART_LIMIT + 100);
      expect(diff(ctx(), { paths: ['big.ts'], part: 4 }).isError).toBe(true);
      expect(diff(ctx(), { paths: ['big.ts'], part: 0 }).isError).toBe(true);
    } finally {
      git(['reset', '-q', '--hard', 'HEAD~1']);
    }
  });
  it('splits at line ends by bytes, losing nothing', () => {
    const text = 'ab\n'.repeat(30_000);
    const parts = splitParts(text);
    expect(parts.join('')).toBe(text);
    expect(parts.every((p) => Buffer.byteLength(p) <= PART_LIMIT && p.endsWith('\n'))).toBe(true);
  });
  it('splits dense text by bytes, losing nothing', () => {
    // Four bytes a character, and one line longer than a part.
    const emoji = '😀'.repeat(PART_LIMIT);
    const split = splitParts(emoji);
    expect(split.join('')).toBe(emoji);
    expect(split.every((p) => Buffer.byteLength(p) <= PART_LIMIT)).toBe(true);
    expect(splitParts('')).toEqual(['']);
  });
  it('lists and counts the changes', () => {
    expect(listing(ctx(), '--name-status').text).toMatch(/^R\d+\told\.ts\tnew\.ts$/m);
    expect(listing(ctx(), '--stat').text).toContain('src/a.ts');
  });
  it('shows a file at HEAD or the base, and refuses any other ref', () => {
    expect(show(ctx(), { ref: 'HEAD', path: 'src/a.ts' }).text).toBe('a\nb\n');
    expect(show(ctx(), { ref: 'origin/main', path: 'src/a.ts' }).text).toBe('a\n');
    expect(show(ctx(), { ref: 'HEAD', path: 'gone.ts' })).toEqual({
      text: 'HEAD holds no gone.ts',
      isError: true,
    });
    expect(show(ctx(), { ref: 'HEAD~1', path: 'src/a.ts' }).isError).toBe(true);
    expect(show(ctx(), { ref: 'HEAD', path: '--help' }).isError).toBe(true);
  });
  it("lists the PR's commits and shows one of them, and no other", () => {
    expect(log(ctx()).text).toMatch(/^[0-9a-f]+ A <a@x> Change a, move old$/m);
    expect(commit(ctx(), { sha: prSha.slice(0, 8) }).text).toContain('src/a.ts');
    const base = git(['rev-parse', 'origin/main']).trim();
    expect(commit(ctx(), { sha: base }).isError).toBe(true);
    expect(commit(ctx(), { sha: '--all' }).isError).toBe(true);
  });
});

describe('GitHub tools', () => {
  const comments = 'GET https://api.github.com/repos/o/r/issues/7/comments?per_page=100';
  const summary = {
    id: 3,
    body: `${SUMMARY_MARKER}\nold`,
    user: { login: 'github-actions[bot]' },
  };
  const legacy = {
    id: 2,
    body: `${SUMMARY_MARKER}\nfrom the action`,
    user: { login: 'claude[bot]' },
  };
  const forged = { id: 4, body: `${SUMMARY_MARKER}\nfake`, user: { login: 'someone' } };

  it('reads the PR and its earlier summary, ignoring look-alikes', async () => {
    const result = await pr(
      ctx({
        'GET https://api.github.com/repos/o/r/pulls/7': [
          200,
          { title: 'T', body: 'B', user: { login: 'u' }, head: { ref: 'b' } },
        ],
        'GET https://api.github.com/repos/o/r/pulls/7/comments?per_page=100': [
          200,
          [{ path: 'src/a.ts', line: 2, body: 'fix', user: { login: 'claude[bot]' } }],
        ],
        [comments]: [200, [summary, forged]],
      }),
    );
    const data = JSON.parse(result.text);
    expect(data).toMatchObject({ title: 'T', description: 'B', earlierSummary: summary.body });
    expect(data.reviewComments).toEqual([{ path: 'src/a.ts', line: 2, author: 'claude[bot]', body: 'fix' }]);
  });
  it('replaces the earlier summary, or posts one, always with the marker', async () => {
    const calls: { url: string; method?: string; body?: string }[] = [];
    const replaced = await postSummary(
      ctx(
        {
          [comments]: [200, [summary]],
          'PATCH https://api.github.com/repos/o/r/issues/comments/3': [200, {}],
        },
        calls,
      ),
      { body: 'new' },
    );
    expect(replaced.text).toContain('Replaced');
    expect(JSON.parse(calls.at(-1)?.body ?? '{}').body).toBe(`${SUMMARY_MARKER}\nnew`);
    const posted = await postSummary(
      ctx({
        [comments]: [200, [forged]],
        'POST https://api.github.com/repos/o/r/issues/7/comments': [201, { id: 9 }],
      }),
      { body: `${SUMMARY_MARKER}\nfirst` },
    );
    expect(posted.text).toBe('Posted the summary comment (9).');
    // claude-code-action's summary is claude[bot]'s, which the job's token
    // can't edit: it's read, and a new one posted.
    const fresh = await postSummary(
      ctx({
        [comments]: [200, [legacy]],
        'POST https://api.github.com/repos/o/r/issues/7/comments': [201, { id: 10 }],
      }),
      { body: 'x' },
    );
    expect(fresh.text).toBe('Posted the summary comment (10).');
    expect((await postSummary(ctx(), { body: ' ' })).isError).toBe(true);
  });
  it('comments only on files the PR changes, on the head commit', async () => {
    const calls: { url: string; method?: string; body?: string }[] = [];
    const route = 'POST https://api.github.com/repos/o/r/pulls/7/comments';
    const made = await inlineComment(ctx({ [route]: [201, { id: 5 }] }, calls), {
      path: 'src/a.ts',
      line: 2,
      startLine: 1,
      body: 'Bug',
    });
    expect(made.text).toBe('Commented on src/a.ts:2 (5).');
    expect(JSON.parse(calls.at(-1)?.body ?? '{}')).toEqual({
      body: `Bug\n\n${REVIEW_MARKER}`,
      commit_id: prSha,
      path: 'src/a.ts',
      line: 2,
      side: 'RIGHT',
      start_line: 1,
      start_side: 'RIGHT',
    });
    for (const bad of [
      { path: 'README.md', line: 1, body: 'x' },
      { path: 'src/a.ts', line: 0, body: 'x' },
      { path: 'src/a.ts', line: 2, startLine: 2, body: 'x' },
      { path: 'src/a.ts', line: 2, side: 'UP', body: 'x' },
      { path: 'src/a.ts', line: 2, body: '' },
    ]) {
      expect((await inlineComment(ctx(), bad)).isError).toBe(true);
    }
    const refused = await inlineComment(ctx({ [route]: [422, { message: 'line not in diff' }] }), {
      path: 'src/a.ts',
      line: 99,
      body: 'x',
    });
    expect(refused).toMatchObject({ isError: true });
    expect(refused.text).toContain('422');
  });
});

describe('git tools, on their edges', () => {
  it('refuses a path that is empty, has a NUL, starts with a dash or is not text', () => {
    for (const bad of ['', 'a\0b', '-x', 5, null]) {
      expect(diff(ctx(), { paths: [bad] }), String(bad)).toEqual({
        text: 'paths must be a list of paths',
        isError: true,
      });
    }
    expect(show(ctx(), { ref: 'HEAD', path: '' }).text).toBe('path must be a repository path');
    expect(show(ctx(), { ref: 'HEAD', path: 5 }).text).toBe('path must be a repository path');
    expect(show(ctx(), { ref: ['HEAD'], path: 'src/a.ts' }).text).toBe('ref must be HEAD or origin/main');
  });
  it('numbers a diff in one part too, and hands out the last part, whole and in order', () => {
    const one = diff(ctx(), { paths: ['src/a.ts'], part: 1 });
    expect(one.text.startsWith('Part 1 of 1 of this diff.\ndiff --git')).toBe(true);
    expect(diff(ctx(), { paths: ['src/a.ts'], part: 2 })).toEqual({
      text: 'there are only 1 parts',
      isError: true,
    });
    const big = path.join(repoDir, 'big2.ts');
    writeFileSync(big, 'y'.repeat(100).concat('\n').repeat(450));
    git(['add', 'big2.ts']);
    git(['commit', '-q', '-m', 'big2']);
    try {
      const bodies = [1, 2, 3].map((part) => {
        const text = diff(ctx(), { paths: ['big2.ts'], part }).text;
        expect(text.startsWith(`Part ${part} of 3 of this diff.\n`)).toBe(true);
        return text.slice(`Part ${part} of 3 of this diff.\n`.length);
      });
      const whole = git(['diff', '-M', 'origin/main...HEAD', '--', 'big2.ts']);
      expect(bodies.join('')).toBe(whole);
    } finally {
      git(['reset', '-q', '--hard', 'HEAD~1']);
    }
  });
  it('splits a diff to the byte: exactly the limit fits', () => {
    const line = `${'x'.repeat(PART_LIMIT / 2 - 1)}\n`;
    expect(splitParts(line + line)).toEqual([line + line]);
  });
  it('splits a diff to the byte: one more does not fit', () => {
    const line = `${'x'.repeat(PART_LIMIT / 2 - 1)}\n`;
    expect(splitParts(`${line}${line}y`)).toEqual([line + line, 'y']);
  });
  it('cuts a line over the limit', () => {
    // A line of the limit alone is one part; a byte more is cut inside it.
    expect(splitParts('x'.repeat(PART_LIMIT)).map((p) => p.length)).toEqual([PART_LIMIT]);
    expect(splitParts('x'.repeat(PART_LIMIT + 5)).map((p) => p.length)).toEqual([PART_LIMIT, 5]);
    // A line over the limit starts a part of its own.
    expect(splitParts(`short\n${'x'.repeat(PART_LIMIT + 5)}`).map((p) => p.length)).toEqual([6, PART_LIMIT, 5]);
  });
  it('takes a commit by a hash alone, whole', () => {
    const hash = prSha.slice(0, 8);
    for (const sha of [`x${hash}`, `${hash}zz`, `-${hash}`, [hash], 5, undefined]) {
      expect(commit(ctx(), { sha }), String(sha)).toEqual({
        text: 'sha must be a commit hash',
        isError: true,
      });
    }
    expect(commit(ctx(), { sha: 'a'.repeat(40) }).text).toBe(`${'a'.repeat(40)} is not one of this PR's commits`);
  });
});

describe('GitHub tools, on their edges', () => {
  const comments = 'GET https://api.github.com/repos/o/r/issues/7/comments?per_page=100';
  const pulls = 'GET https://api.github.com/repos/o/r/pulls/7';
  const pullComments = 'GET https://api.github.com/repos/o/r/pulls/7/comments?per_page=100';
  const bot = { login: 'github-actions[bot]' };
  const marked = `${SUMMARY_MARKER}\nbody`;

  it('reads a PR whose comments have no author, and skips a summary that is malformed', async () => {
    const result = await pr(
      ctx({
        [pulls]: [200, { title: 'T' }],
        [pullComments]: [200, [{ path: 'a.ts', line: 1, body: 'x' }, null]],
        [comments]: [
          200,
          [
            { id: 1, body: marked },
            { id: 2, body: 5, user: bot },
            { id: '3', body: marked, user: bot },
            { id: 4, body: 'no marker', user: bot },
            { body: marked, user: bot },
            { id: 6, body: marked, user: { login: 7 } },
            null,
          ],
        ],
      }),
    );
    const data = JSON.parse(result.text);
    expect(data.earlierSummary).toBeNull();
    expect(data.reviewComments).toEqual([{ path: 'a.ts', line: 1, body: 'x' }, {}]);
  });
  it('posts the body as it is when it already starts with the marker, never doubling it', async () => {
    const calls: { url: string; method?: string; body?: string }[] = [];
    const route = 'POST https://api.github.com/repos/o/r/issues/7/comments';
    const sent = async (body: unknown) => {
      calls.length = 0;
      const result = await postSummary(ctx({ [comments]: [200, []], [route]: [201, { id: 1 }] }, calls), { body });
      return { result, sent: JSON.parse(calls.at(-1)?.body ?? '{}').body };
    };
    expect((await sent(`${SUMMARY_MARKER}\nfirst`)).sent).toBe(`${SUMMARY_MARKER}\nfirst`);
    expect((await sent(`first\n${SUMMARY_MARKER}`)).sent).toBe(`${SUMMARY_MARKER}\nfirst\n${SUMMARY_MARKER}`);
    for (const bad of ['', '  \n', 5, undefined]) {
      expect((await sent(bad)).result, String(bad)).toEqual({
        text: 'body must be the summary',
        isError: true,
      });
    }
  });

  describe('an inline comment', () => {
    const route = 'POST https://api.github.com/repos/o/r/pulls/7/comments';
    const comment = async (input: Record<string, unknown>) => {
      const calls: { url: string; method?: string; body?: string }[] = [];
      const result = await inlineComment(ctx({ [route]: [201, { id: 5 }] }, calls), {
        path: 'src/a.ts',
        body: 'Bug',
        ...input,
      });
      return { result, sent: calls.map((c) => JSON.parse(c.body ?? '{}')) };
    };

    it('asks for a line number from 1, a whole one', async () => {
      for (const line of [0, -3, 1.5, 0.5, '2', undefined, null]) {
        const { result, sent } = await comment({ line });
        expect(result, String(line)).toEqual({ text: 'line must be a line number', isError: true });
        expect(sent).toEqual([]);
      }
      expect((await comment({ line: 1 })).result.text).toBe('Commented on src/a.ts:1 (5).');
    });
    it('asks for a start line, a whole number before the line', async () => {
      for (const startLine of [2, 5, 1.5, '1', null]) {
        const { result, sent } = await comment({ line: 2, startLine });
        expect(result, String(startLine)).toEqual({
          text: 'startLine must be a line number before line',
          isError: true,
        });
        expect(sent).toEqual([]);
      }
      const { sent } = await comment({ line: 2, startLine: 1, side: 'LEFT' });
      expect(sent[0]).toMatchObject({ start_line: 1, start_side: 'LEFT', side: 'LEFT' });
    });
    it('puts the comment on the right side unless the left is asked for, and nothing else', async () => {
      expect((await comment({ line: 2 })).sent[0]).toEqual({
        body: `Bug\n\n${REVIEW_MARKER}`,
        commit_id: prSha,
        path: 'src/a.ts',
        line: 2,
        side: 'RIGHT',
      });
      expect((await comment({ line: 2, side: 'LEFT' })).sent[0].side).toBe('LEFT');
      for (const side of ['UP', 'right', 5, null]) {
        const { result, sent } = await comment({ line: 2, side });
        expect(result, String(side)).toEqual({ text: 'side must be RIGHT or LEFT', isError: true });
        expect(sent).toEqual([]);
      }
    });
    it('asks for a body with something in it', async () => {
      for (const body of ['', '  \n', 5, undefined, null]) {
        const { result, sent } = await comment({ line: 2, body });
        expect(result, String(body)).toEqual({ text: 'body must be the comment', isError: true });
        expect(sent).toEqual([]);
      }
    });
  });
});
