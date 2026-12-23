// More of hook.ts's behaviour, pinned case by case: the shell words and chains it reads, the `gh
// api` calls it recognises and which it ignores, the pushes it takes for the plain one, and what
// `run` and `afterCommit` answer for each event.

import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  afterCommit,
  apiCall,
  pushing,
  pushOf,
  readAfter,
  readyCall,
  run,
  split,
  verdict,
  words,
  toLocalRun,
  workDir,
} from './hook.ts';
import type { Deps } from './hook.ts';
import type { Deps as PreDeps } from './preflight.ts';

// body.ts is loaded here, outside any test, and every later fresh import gets this copy: run again
// inside a test, its module-level patterns count as covered by that test alone, so Stryker tries
// their mutants against it and not against body.ts's own tests.
const body = await vi.importActual<typeof import('./body.ts')>('./body.ts');
vi.doMock('./body.ts', () => body);
// So is prose/check.ts, with the rules it loads.
const prose = await vi.importActual<typeof import('../prose/check.ts')>('../prose/check.ts');
vi.doMock('../prose/check.ts', () => prose);

const texts = (line: string) => words(line).map((w) => w.text);

describe('words, in detail', () => {
  it('ends no word on leading, trailing or repeated spaces', () => {
    expect(words(' a')).toEqual([{ text: 'a', dynamic: false }]);
    expect(texts('a  b ')).toEqual(['a', 'b']);
    expect(words('')).toEqual([]);
    expect(words('   ')).toEqual([]);
  });

  it('marks a backtick as expanded, quoted or not, and a dollar in or out of quotes', () => {
    expect(words('"`x`"')).toEqual([{ text: '`x`', dynamic: true }]);
    expect(words('`x`')).toEqual([{ text: '`x`', dynamic: true }]);
    expect(words('"a$b"')).toEqual([{ text: 'a$b', dynamic: true }]);
    expect(words("'$a`b`'")).toEqual([{ text: '$a`b`', dynamic: false }]);
    expect(words('"\\$a"')).toEqual([{ text: '$a', dynamic: false }]);
  });

  it('joins what a line continuation splits, and splits on any other newline', () => {
    expect(texts('foo\\\nbar')).toEqual(['foobar']);
    expect(texts('a\nb')).toEqual(['a', 'b']);
    expect(texts('a\\\n')).toEqual(['a']);
  });

  it('keeps a backslash that ends the text, and makes the next character plain otherwise', () => {
    expect(texts('a\\')).toEqual(['a\\']);
    expect(texts('\\a')).toEqual(['a']);
    expect(texts('\\ ')).toEqual([' ']);
    expect(texts('a\\bc')).toEqual(['abc']);
  });
});

describe('split, in detail', () => {
  it('takes a heredoc written any of the ways the shell takes one', () => {
    const cases: [string, string][] = [
      ['cat <<EOF\nbody\nEOF', 'body'],
      ['cat << EOF\nbody\nEOF', 'body'],
      ['cat <<-EOF\n\tbody\n\tEOF', '\tbody'],
      ['cat <<"EOF"\nbody\nEOF', 'body'],
      ["cat <<'EOF'\nbody\nEOF", 'body'],
      ['cat <<EOF > out.md\nbody\nEOF', 'body'],
      ['cat <<EOF\nbody\nEOF   \nafter', 'body'],
      ['cat <<EOF\nbody\nEOF', 'body'],
      ['cat <<EOF\na\nEOFX\nb\nEOF', 'a\nEOFX\nb'],
      ['cat <<EOF\na\n  EOF', 'a'],
    ];
    for (const [command, heredoc] of cases) expect(split(command).heredoc, command).toBe(heredoc);
    expect(split('cat <<EOF\nbody\nEOF\ngit push').commands).toEqual(['cat', 'git push']);
    expect(split("cat <<'EOF' > out.md && gh api x\nbody\nEOF").commands).toEqual(['cat  > out.md', 'gh api x']);
  });

  it('knows the text of each file the line writes from a heredoc', () => {
    const files = (command: string) => Object.fromEntries(split(command).files);
    expect(files("cat > a.md <<'EOF'\nbody\nEOF\ncat <<EOF >'b.md' && x > no.md\ntwo\nlines\nEOF")).toEqual({
      'a.md': 'body\n',
      'b.md': 'two\nlines\n',
    });
    expect(files('cat > a.md <<EOF\none\nEOF\ncat >> a.md <<EOF\ntwo\nEOF')).toEqual({ 'a.md': 'one\ntwo\n' });
    // An append to a file from before, an error stream and another command's file hold more, or something else.
    for (const other of ['cat >> a.md <<EOF', 'cat 2> a.md <<EOF', 'x > a.md; cat <<EOF', 'cat <<EOF; x > a.md']) {
      expect(files(`${other}\nbody\nEOF`), other).toEqual({});
    }
  });

  it('reads a file as sent, and not at all when the command may change it another way', () => {
    const sent = (command: string, file = 'b.md') => readAfter(split(command), () => 'OLD')(file);
    const cat = 'cat > b.md <<EOF\nnew\nEOF';
    const send = 'gh api x -F body=@b.md';
    expect(sent(send)).toBe('OLD');
    expect(sent(`${cat}\n${send}`)).toBe('new\n');
    expect(sent(`${cat}\n${send}`, './b.md')).toBe('new\n');
    expect(sent(`${cat}\n${send}`, 'other.md')).toBe('OLD');
    for (const harmless of [
      `${send} 2>&1 >/dev/null`,
      `${send} > out.json 2>err.log`,
      `${send} -f title="A \\" > b.md" --jq '.n > b.md'`,
      `wc -w b.md && ${send}`,
      `git add b.md && ${send}`,
    ]) {
      expect(sent(`${cat}\n${harmless}`), harmless).toBe('new\n');
    }
    for (const change of [
      'python3 - > b.md <<EOF\nprint(1)\nEOF',
      'cat top.md - > b.md <<EOF\nend\nEOF',
      'cat >> b.md <<EOF\nend\nEOF',
      "python3 - <<EOF\nopen('b.md', 'w')\nEOF",
      'gh api x > b.md',
      'gh api x >b.md',
      'git checkout b.md',
      'fix-cat b.md',
      "gh api x >'b.md'",
      'gh api x --jq "a" >> "b.md"',
      `${cat}\nnode describe.ts ./b.md`,
      `${cat} && sed -i s/a/b/ b.md`,
    ]) {
      expect(sent(`${change}\n${send}`), change).toBeNull();
    }
  });

  it('does not close a heredoc on another tag, or on one the line merely starts with', () => {
    expect(split('cat <<EOF\nbody\nEND').heredoc).toBeNull();
    expect(split('cat <<EOF\nbody\nEOFX').heredoc).toBeNull();
    expect(split("cat <<'EOF\nbody\nEOF").heredoc).toBeNull();
  });

  it('leaves a backslash in single quotes alone, and a lone & or a redirection joined', () => {
    expect(split("echo 'a\\' && b").commands).toEqual(["echo 'a\\'", 'b']);
    expect(split('cmd 2>&1 | tail').commands).toEqual(['cmd 2>&1', 'tail']);
    expect(split('a & b').commands).toEqual(['a & b']);
    expect(split('a && b').commands).toEqual(['a', 'b']);
    expect(split('a||b').commands).toEqual(['a', 'b']);
    expect(split('a\\;b').commands).toEqual(['a\\;b']);
  });
});

describe('apiCall, in detail', () => {
  const read = (file: string) => (file === 'body.md' ? 'FROM FILE' : null);
  const call = (command: string, heredoc: string | null = null) => apiCall(command, heredoc, read);

  it('wants the words gh and api, in that order, first', () => {
    expect(call('git api repos/o/r/pulls -f body=x')).toBeNull();
    expect(call('gh pr repos/o/r/pulls -f body=x')).toBeNull();
    expect(call('gh')).toBeNull();
    expect(call('')).toBeNull();
    expect(call('gh api repos/o/r/pulls -f body=x')).not.toBeNull();
  });

  it('reads a method only from -X or --method, whole or joined', () => {
    expect(call('gh api repos/o/r/pulls/7 --dry-X PATCH -f body=x')).toBeNull();
    expect(call('gh api repos/o/r/pulls -f body=x --a-XPATCH')?.kind).toBe('create');
    expect(call('gh api repos/o/r/pulls -f body=x --a--method=PATCH')?.kind).toBe('create');
    expect(call('gh api repos/o/r/pulls/7 -f body=x --method PATCH')?.kind).toBe('edit');
    expect(call('gh api repos/o/r/pulls/7 -f body=x --method=PATCH')?.kind).toBe('edit');
    expect(call('gh api repos/o/r/pulls/7 -f body=x -XPATCH')?.kind).toBe('edit');
  });

  it('reads a field only from -f, -F, --raw-field and --field, with a key', () => {
    expect(call('gh api repos/o/r/pulls --field-x head=feature -f body=y')?.head).toBeNull();
    expect(call('gh api repos/o/r/pulls a-f head=z -f body=y')?.head).toBeNull();
    expect(call('gh api repos/o/r/pulls -f =x')).toBeNull();
    expect(call('gh api repos/o/r/pulls -f nokey')).toBeNull();
    expect(call('gh api repos/o/r/pulls --field head=h -f body=y')?.head).toBe('h');
    expect(call('gh api repos/o/r/pulls --raw-field head=h -f body=y')?.head).toBe('h');
    expect(call('gh api repos/o/r/pulls -F head=h -f body=y')?.head).toBe('h');
    expect(call('gh api repos/o/r/pulls -f head= -f body=y')?.head).toBe('');
  });

  it('reads @file only from the typed fields: -F and --field, never the raw ones', () => {
    expect(call('gh api repos/o/r/pulls --raw-field body=@body.md')?.body).toBe('@body.md');
    expect(call('gh api repos/o/r/pulls -f body=@body.md')?.body).toBe('@body.md');
    expect(call('gh api repos/o/r/pulls --field body=@body.md')?.body).toBe('FROM FILE');
    expect(call('gh api repos/o/r/pulls -F body=@body.md')?.body).toBe('FROM FILE');
    expect(call('gh api repos/o/r/pulls -F body=@missing.md')?.body).toBeNull();
  });

  it('skips the value of an option that takes one, and no word after one that does not', () => {
    expect(call('gh api repos/o/r/pulls foo-H -f body=x')?.body).toBe('x');
    expect(call('gh api repos/o/r/pulls -Hfoo -f body=x')?.body).toBe('x');
    expect(call('gh api repos/o/r/pulls --jq-x -f body=x')?.body).toBe('x');
    expect(call('gh api -H A:b repos/o/r/pulls -f body=x')?.body).toBe('x');
    expect(call('gh api --cache 1h repos/o/r/pulls -f body=x')?.body).toBe('x');
    expect(call('gh api --hostname h repos/o/r/pulls -f body=x')?.body).toBe('x');
    expect(call('gh api -t T repos/o/r/pulls -f body=x')?.body).toBe('x');
    expect(call('gh api --template T repos/o/r/pulls -f body=x')?.body).toBe('x');
    expect(call('gh api -q .x repos/o/r/pulls -f body=x')?.body).toBe('x');
    expect(call('gh api --header A:b repos/o/r/pulls -f body=x')?.body).toBe('x');
  });

  it('takes the first word that is no option as the route, and no other', () => {
    expect(call('gh api repos/o/r/pulls extra -f body=x')?.kind).toBe('create');
    expect(call('gh api -x repos/o/r/pulls -f body=x')?.kind).toBe('create');
    expect(call('gh api -x- repos/o/r/pulls -f body=x')?.kind).toBe('create');
    expect(call('gh api //repos/o/r/pulls -f body=x')?.kind).toBe('create');
    expect(call('gh api repos/o/r/pulls?per_page=1 -f body=x')?.kind).toBe('create');
    expect(call("gh api 'repos/o/r/pulls/7?a\nb' -X PATCH -f body=x")).toBeNull();
  });

  it('takes only the pulls and issues of one owner/name, by their whole route', () => {
    expect(call('gh api xrepos/o/r/pulls -f body=x')).toBeNull();
    expect(call('gh api repos/o/r/pulls/x -f body=x')).toBeNull();
    expect(call('gh api -X PATCH repos/o/r/pulls/7/comments -f body=x')).toBeNull();
    expect(call('gh api -X POST repos/o/r/pulls/7 -f body=x')).toBeNull();
    expect(call('gh api -X PATCH repos/o/r/pulls -f body=x')).toBeNull();
    expect(call('gh api repos/jbhirsh/ci/pulls -f body=x')).toMatchObject({
      repo: 'jbhirsh/ci',
      number: null,
    });
    expect(call('gh api -X PATCH repos/jbhirsh/BoardGames/issues/123 -f body=x')).toMatchObject({
      repo: 'jbhirsh/BoardGames',
      number: 123,
      kind: 'edit',
    });
    expect(call('gh api -X PATCH repos/ab/cd/pulls/45 -f body=x')?.number).toBe(45);
  });

  it('reads $(cat file) only when that is the whole value, with any space after cat', () => {
    expect(call('gh api repos/o/r/pulls -f body="$(cat  body.md)"')?.body).toBe('FROM FILE');
    expect(call('gh api repos/o/r/pulls -f body="$(cat\tbody.md)"')?.body).toBe('FROM FILE');
    expect(call('gh api repos/o/r/pulls -f body="x$(cat body.md)"')?.body).toBeNull();
    expect(call('gh api repos/o/r/pulls -f body="$(cat body.md)x"')?.body).toBeNull();
    expect(call('gh api repos/o/r/pulls -f body="$(cat)"')?.body).toBeNull();
  });

  it('reads no body from a call with none, or whose JSON input has none', () => {
    expect(call('gh api repos/o/r/pulls -f title=T')?.body).toBeNull();
    expect(call('gh api repos/o/r/pulls --input in.json')?.body).toBeNull();
    const json = (text: string) => apiCall('gh api repos/o/r/pulls --input in.json', null, () => text);
    expect(json('{"title":"x"}')?.body).toBeNull();
    expect(json('{"body":3}')?.body).toBeNull();
    expect(json('null')?.body).toBeNull();
    expect(json('{"body":""}')?.body).toBe('');
    expect(call('gh api repos/o/r/pulls --input -', null)?.body).toBeNull();
  });
});

describe('readyCall', () => {
  it('finds the PR a ready_for_review call marks, whatever owner, name and number', () => {
    expect(readyCall('gh api -X POST repos/jbhirsh/ci/pulls/123/ccr/ready_for_review')).toEqual({
      repo: 'jbhirsh/ci',
      number: 123,
    });
    expect(readyCall('gh api /repos/jbhirsh/ci/pulls/12/ccr/ready_for_review/')).toEqual({
      repo: 'jbhirsh/ci',
      number: 12,
    });
    expect(readyCall('gh api repos/o/r/pulls/7/ccr/ready_for_review?x=1')).toEqual({
      repo: 'o/r',
      number: 7,
    });
  });

  it('finds nothing in another command, another route or a call with no route', () => {
    expect(readyCall('gh')).toBeNull();
    expect(readyCall('git api repos/o/r/pulls/7/ccr/ready_for_review')).toBeNull();
    expect(readyCall('gh pr repos/o/r/pulls/7/ccr/ready_for_review')).toBeNull();
    expect(readyCall('gh api repos/o/r/pulls/7/ccr/ready_for_review/x')).toBeNull();
    expect(readyCall('gh api xrepos/o/r/pulls/7/ccr/ready_for_review')).toBeNull();
    expect(readyCall('gh api repos/o/r/pulls/7/ccr/ready_for_reviewx')).toBeNull();
    expect(readyCall('gh api repos/o/r/pulls/x/ccr/ready_for_review')).toBeNull();
    expect(readyCall('gh api repos/o/r/pulls/7')).toBeNull();
  });
});

describe('pushOf, in detail', () => {
  it('needs git as the command, with only options before push', () => {
    expect(pushOf('foo -x push')).toBeNull();
    expect(pushOf('git --no-pager push')).toEqual({ branch: '', remote: null });
    expect(pushOf('git -c push')).toEqual({ branch: '', remote: null });
    expect(pushOf('git -C x push')).toEqual({ branch: '', remote: null });
    expect(pushOf('git')).toBeNull();
  });

  it('reads a redirection as one only when it is a whole operator, or leads the word', () => {
    const plain = { branch: 'feature', remote: 'origin' };
    expect(pushOf('git push x> y')).toEqual({ branch: 'y', remote: 'x>' });
    expect(pushOf('git push x< y')).toEqual({ branch: 'y', remote: 'x<' });
    expect(pushOf('git push origin feature < in')).toEqual(plain);
    expect(pushOf('git push origin feature 2< in')).toEqual(plain);
    expect(pushOf('git push origin feature 2>> out')).toEqual(plain);
    expect(pushOf('git push origin feature &>> out')).toEqual(plain);
    expect(pushOf('git push origin <in feature')).toEqual(plain);
    expect(pushOf('git push origin a>b')).toMatchObject({ branch: null });
    expect(pushOf('git push origin feature x2>')).toMatchObject({ branch: null });
  });

  it('gives up on the options that change what is sent, only when they are whole', () => {
    expect(pushOf('git push origin a--tags')).toEqual({ branch: 'a--tags', remote: 'origin' });
    expect(pushOf('git push --dry-run-x origin')).toEqual({ branch: '', remote: 'origin' });
    expect(pushOf('git push --prune-x origin')).toEqual({ branch: '', remote: 'origin' });
    expect(pushOf('git push x-d')).toEqual({ branch: '', remote: 'x-d' });
    expect(pushOf('git push -dx origin')).toEqual({ branch: '', remote: 'origin' });
    expect(pushOf('git push -nx origin')).toEqual({ branch: '', remote: 'origin' });
    for (const option of ['--delete', '--tags', '--mirror', '--all', '--prune', '--dry-run', '-d', '-n']) {
      expect(pushOf(`git push ${option} origin`), option).toEqual({ branch: null, remote: null });
    }
    expect(pushOf('git push --push-option x origin feature')).toEqual({
      branch: 'feature',
      remote: 'origin',
    });
    expect(pushOf('git push --repo r origin feature')).toEqual({
      branch: 'feature',
      remote: 'origin',
    });
    expect(pushOf('git push --receive-pack p origin feature')).toEqual({
      branch: 'feature',
      remote: 'origin',
    });
    expect(pushOf('git push --exec p origin feature')).toEqual({
      branch: 'feature',
      remote: 'origin',
    });
  });

  it('takes a ref made of letters, digits, dots, slashes, dashes and underscores, whole', () => {
    expect(pushOf('git push origin feat/x-1_2.3')).toEqual({
      branch: 'feat/x-1_2.3',
      remote: 'origin',
    });
    expect(pushOf('git push origin feature+x')).toEqual({ branch: null, remote: 'origin' });
    expect(pushOf('git push origin HEAD')).toEqual({ branch: '', remote: 'origin' });
    expect(pushOf('git push origin HEAD:x')).toEqual({ branch: '', remote: 'origin' });
    expect(pushOf('git push origin a:b+')).toEqual({ branch: null, remote: 'origin' });
    expect(pushOf('git push origin a+:b')).toEqual({ branch: null, remote: 'origin' });
  });
});

/** The deps of `hook.test.ts`, with the answers each case below changes. */
function checkout(
  over: {
    branch?: string;
    remote?: string;
    pr?: { head: { ref: string; sha: string }; body?: string } | Error;
    threads?: unknown[];
  } = {},
): Deps & { asked: string[] } {
  const { branch = 'feature', remote = 'https://github.com/o/r.git', threads = [] } = over;
  const asked: string[] = [];
  const pr = over.pr ?? { head: { ref: branch, sha: 'b'.repeat(40) }, body: '' };
  return {
    asked,
    sh: (command, args) => {
      const key = `${command} ${args.join(' ')}`;
      if (key === 'git config --get remote.origin.url') return `${remote}\n`;
      if (key === 'git rev-parse --abbrev-ref HEAD') return `${branch}\n`;
      if (key === 'git rev-parse HEAD') return `${'a'.repeat(40)}\n`;
      if (key.startsWith('git merge-base --is-ancestor')) return '';
      throw new Error(`unexpected ${key}`);
    },
    api: (_method, route) => {
      asked.push(route);
      if (route.endsWith('/ccr/review_threads')) return threads;
      if (/\/pulls\/7$/.test(route)) {
        if (pr instanceof Error) throw pr;
        return pr;
      }
      throw new Error(`unexpected ${route}`);
    },
    read: () => null,
  };
}

const SHAPE = "isn't in the shared shape yet";
const CREATE = "gh api repos/o/r/pulls -f head=feature -f body='Only this'";
const EDIT = "gh api -X PATCH repos/o/r/pulls/7 -f body='Only this'";

describe('verdict, which calls it holds', () => {
  it('holds a call for this repository and branch, and none for another', () => {
    expect(verdict(CREATE, checkout())).toContain(SHAPE);
    expect(verdict(CREATE.replace('o/r', 'o/other'), checkout())).toBeNull();
    expect(verdict(CREATE, checkout({ remote: 'https://github.com/o/other.git' }))).toBeNull();
    expect(verdict(CREATE.replace('head=feature', 'head=other'), checkout())).toBeNull();
    expect(verdict(CREATE.replace(' -f head=feature', ''), checkout())).toContain(SHAPE);
  });

  it('holds an edit of the PR of this branch whose head the checkout has, and no other', () => {
    expect(verdict(EDIT, checkout())).toContain(SHAPE);
    expect(verdict(EDIT, checkout({ pr: { head: { ref: 'other', sha: 'b'.repeat(40) } } }))).toBeNull();
    expect(verdict(EDIT, checkout({ pr: new Error('HTTP 404') }))).toBeNull();
    expect(
      verdict(EDIT, checkout({ branch: 'other', pr: { head: { ref: 'feature', sha: 'b'.repeat(40) } } })),
    ).toBeNull();
  });

  it('says a push is coming only when the PR’s head is not this checkout’s', () => {
    const revised =
      '## Goal\n\nx. Closes #1.\n\n**Example:** none, a sample.\n\n## Changes\n\n### 1. y\n\n<!-- pr-changes:change:1 -->\n[`abc1234`](https://x/commit/abc1234)\n<!-- /pr-changes:change:1 -->\n\n## Checklist\n\n';
    const edit = `gh api -X PATCH repos/o/r/pulls/7 -f body='${revised}'`;
    const here = { head: { ref: 'feature', sha: 'a'.repeat(40) } };
    const behind = { head: { ref: 'feature', sha: 'b'.repeat(40) } };
    expect(verdict(edit, checkout({ pr: here }))).toBeNull();
    expect(verdict(edit, checkout({ pr: behind }))).toContain('Revisions');
  });

  it('keeps checking the commands after a ready call that has no open thread', () => {
    const ready = 'gh api -X POST repos/o/r/pulls/7/ccr/ready_for_review';
    expect(verdict(`${ready} && ${CREATE}`, checkout())).toContain(SHAPE);
    expect(verdict(`${ready}; ${EDIT}`, checkout())).toContain(SHAPE);
    expect(verdict(ready, checkout())).toBeNull();
  });

  it('holds a ready call while a review thread of this repository is open', () => {
    const ready = 'gh api -X POST repos/o/r/pulls/7/ccr/ready_for_review';
    const open = [{ resolved: false, outdated: false, path: 'a.ts', line: 3, comment_ids: [9] }];
    const done = [{ resolved: true, outdated: false, path: 'a.ts', line: 3, comment_ids: [9] }];
    expect(verdict(ready, checkout({ threads: open }))).toContain('1 unresolved review thread');
    expect(verdict(ready, checkout({ threads: done }))).toBeNull();
    expect(verdict(ready.replace('o/r', 'o/other'), checkout({ threads: open }))).toBeNull();
    expect(verdict(ready, checkout({ threads: open, remote: 'https://github.com/O/R.git' }))).toContain('unresolved');
  });
});

describe('a push to a local-run branch', () => {
  it('is recognised by its destination only', () => {
    expect(toLocalRun('git push origin HEAD:refs/heads/claude/local-run-temp')).toBe(true);
    expect(toLocalRun('git push -u origin HEAD:claude/local-run-dominion')).toBe(true);
    expect(toLocalRun('git push origin claude/local-run-temp')).toBe(true);
    expect(toLocalRun('git push origin HEAD:refs/heads/claude/project-thread-x')).toBe(false);
    expect(toLocalRun('git push origin HEAD:refs/heads/claude/local-run-')).toBe(false);
    expect(toLocalRun('git push origin HEAD')).toBe(false);
    expect(toLocalRun('git push')).toBe(false);
    expect(toLocalRun('git push origin a b:claude/local-run-x')).toBe(false);
    expect(toLocalRun('git status')).toBe(false);
    expect(toLocalRun('git push origin claude/local-run-x extra')).toBe(false);
    expect(toLocalRun('git push origin HEAD:xclaude/local-run-a')).toBe(false);
    expect(toLocalRun('git push origin HEAD:refs/heads/claude/local-run-a/b')).toBe(false);
    expect(toLocalRun('git push origin HEAD:refs/heads/refs/heads/claude/local-run-a')).toBe(false);
    expect(toLocalRun('git push origin HEAD:claude/local-runa')).toBe(false);
    expect(toLocalRun('git push origin HEAD:claude/local-run-a%')).toBe(false);
    expect(toLocalRun('git push origin HEAD:refs/heads/claude/local-run-a.b_c-1')).toBe(true);
  });

  it('is not preflighted, while the same branch pushed to its own name is', () => {
    const deps = checkout();
    expect(pushing('git push origin HEAD:refs/heads/claude/local-run-temp', deps)).toBeNull();
    expect(pushing('git push origin HEAD', deps)).toEqual({ moves: false });
  });
});

describe('pushing', () => {
  it('is a push of the checked-out branch, to origin or none, and says whether HEAD moves', () => {
    const deps = checkout();
    expect(pushing('git push origin feature', deps)).toEqual({ moves: false });
    expect(pushing('git push', deps)).toEqual({ moves: false });
    expect(pushing('git push origin HEAD', deps)).toEqual({ moves: false });
    expect(pushing('git push origin other', deps)).toBeNull();
    expect(pushing('git push fork feature', deps)).toBeNull();
    expect(pushing('git push --tags', deps)).toBeNull();
    expect(pushing('git status', deps)).toBeNull();
    expect(pushing('git commit -m x && git push', deps)).toEqual({ moves: true });
    expect(pushing('git status && git push', deps)).toEqual({ moves: false });
  });

  it('is none on a detached HEAD', () => {
    expect(pushing('git push origin HEAD', checkout({ branch: 'HEAD' }))).toBeNull();
    expect(pushing('git push', checkout({ branch: 'HEAD' }))).toBeNull();
  });
});

describe('git options that take a value', () => {
  // `git -c k=v commit` and `git -C dir commit` write commits, but MOVES_HEAD and WRITES_COMMITS
  // skip only options that take no value (`-\S+\s+`), so the value reads as the subcommand and
  // the command is not seen as one that moves HEAD: the preflight then runs for a HEAD that is
  // about to change, which the hold exists to prevent. Remove `.fails` once the regexes skip a
  // value (`-c`, `-C`, `--git-dir`, `--work-tree`).
  it('holds a push chained after a commit made with git -c', () => {
    expect(pushing('git -c user.name=x commit -qm x && git push', checkout())).toEqual({
      moves: true,
    });
  });

  it('checks the commits a git -C commit just wrote', () => {
    const bad = `${'a'.repeat(40)}\x1f\x1fD\x1fd@e.f\x1f${'A'.repeat(73)}\n\nWhy.\n\x1e`;
    const deps: Deps = {
      ...checkout(),
      sh: (command, args) => {
        const key = `${command} ${args.join(' ')}`;
        if (key === 'git rev-parse --abbrev-ref HEAD') return 'feature\n';
        if (args[0] === 'symbolic-ref') return 'origin/main\n';
        if (args[0] === 'log') return bad;
        throw new Error(`unexpected ${key}`);
      },
    };
    const event = JSON.stringify({
      tool_name: 'Bash',
      tool_input: { command: 'git -C . commit -m x' },
    });
    expect(afterCommit(event, deps).code).toBe(2);
  });
});

describe('run, answers', () => {
  const event = (command: string, tool = 'Bash') => JSON.stringify({ tool_name: tool, tool_input: { command } });
  const nothing = { code: 0, message: '' };
  const never: PreDeps = {
    sh: () => {
      throw new Error('preflight ran');
    },
    api: () => {
      throw new Error('preflight ran');
    },
    run: () => {
      throw new Error('preflight ran');
    },
    exists: () => false,
    root: '/app',
  };

  /** A preflight whose checkout has a PR-less branch with these commits. */
  const pre = (log: string, files = ''): PreDeps => ({
    sh: (command, args) => {
      const key = `${command} ${args.join(' ')}`;
      if (key === 'git config --get remote.origin.url') return 'https://github.com/o/r.git\n';
      if (key === 'git rev-parse --abbrev-ref HEAD') return 'feature\n';
      if (key.startsWith('git fetch')) return '';
      if (args[0] === 'diff') return files;
      if (args[0] === 'log') return log;
      throw new Error(`unexpected ${key}`);
    },
    api: (_method, route) => {
      if (route.includes('/pulls?')) return [];
      if (route === 'repos/o/r') return { default_branch: 'main' };
      throw new Error(`unexpected ${route}`);
    },
    run: () => ({ status: 0, output: '' }),
    exists: () => false,
    root: '/nonexistent-app',
  });
  const commitLog = (subject: string) => `${'c'.repeat(40)}\x1f\x1fDev\x1fd@e.f\x1f${subject}\n\nWhy.\n\x1e`;

  it('answers nothing for an event that is not a Bash command', async () => {
    expect(await run(event(CREATE, 'Read'), checkout(), never)).toEqual(nothing);
    expect(await run(event('git push', 'Edit'), checkout(), never)).toEqual(nothing);
    expect(await run(JSON.stringify({ tool_name: 'Bash' }), checkout(), never)).toEqual(nothing);
    expect(await run(JSON.stringify({ tool_name: 'Bash', tool_input: {} }), checkout(), never)).toEqual(nothing);
    expect(await run(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 3 } }), checkout(), never)).toEqual(
      nothing,
    );
  });

  it('answers the block message for a bad call, ahead of any push', async () => {
    const out = await run(event(`${CREATE} && git push`), checkout(), never);
    expect(out.code).toBe(2);
    expect(out.message).toContain(SHAPE);
  });

  it('lets a push through with the notes of what the preflight could not check', async () => {
    const out = await run(event('git push'), checkout(), pre(commitLog('Add a'), 'a.ts\0'));
    expect(out).toEqual({
      code: 0,
      message: "Prettier wasn't run: the app's node_modules has none (npm ci).",
    });
    expect(await run(event('git push'), checkout(), pre(commitLog('Add a')))).toEqual(nothing);
  });

  it('blocks a push the preflight fails, with its message', async () => {
    const out = await run(event('git push'), checkout(), pre(commitLog('A'.repeat(73))));
    expect(out.code).toBe(2);
    expect(out.message).toContain('Preflight: this push would fail CI');
    expect(out.message).toContain('subject is 73 characters');
  });

  it('holds a push that moves HEAD in the same command, whatever the preflight would say', async () => {
    const out = await run(event('git commit -qm x && git push'), checkout(), never);
    expect(out.code).toBe(2);
    expect(out.message).toMatch(/^Preflight: this command changes HEAD and pushes in one go/);
  });
});

describe('afterCommit, answers', () => {
  const event = (command: string, tool = 'Bash') => JSON.stringify({ tool_name: tool, tool_input: { command } });
  const bad = `${'a'.repeat(40)}\x1f\x1fD\x1fd@e.f\x1f${'A'.repeat(73)}\n\nWhy.\n\x1e`;
  const nothing = { code: 0, message: '' };

  /** A checkout whose default branch is `base`, or unreadable, and that records the range asked. */
  const at = (base: string | Error, branch = 'feature') => {
    const ranges: string[] = [];
    const deps: Deps = {
      ...checkout(),
      sh: (command, args) => {
        const key = `${command} ${args.join(' ')}`;
        if (key === 'git rev-parse --abbrev-ref HEAD') return `${branch}\n`;
        if (key === 'git symbolic-ref --short refs/remotes/origin/HEAD') {
          if (base instanceof Error) throw base;
          return `${base}\n`;
        }
        if (args[0] === 'log') {
          ranges.push(args.at(-1) as string);
          return bad;
        }
        throw new Error(`unexpected ${key}`);
      },
    };
    return { deps, ranges };
  };

  it('compares with the default branch as fetched, trimmed, or with origin/main when unknown', () => {
    const named = at('origin/develop');
    expect(afterCommit(event('git commit -m x'), named.deps).code).toBe(2);
    expect(named.ranges).toEqual(['origin/develop..HEAD']);
    const unknown = at(new Error('no origin/HEAD'));
    expect(afterCommit(event('git commit -m x'), unknown.deps).code).toBe(2);
    expect(unknown.ranges).toEqual(['origin/main..HEAD']);
  });

  it('names each failing commit and says how to fix them', () => {
    const out = afterCommit(event('git commit -m x'), at('origin/main').deps);
    expect(out.message.split('\n')[0]).toMatch(/^Commit messages: CI would fail these commits/);
    expect(out.message).toContain(`commit ${'a'.repeat(7)} "${'A'.repeat(73)}": `);
  });

  it('looks after any command of a chain that writes commits, and after none else', () => {
    for (const command of [
      'git add . && git commit -m x',
      'git rebase main',
      'git cherry-pick abc',
      'git am p.patch',
      'git merge main',
      'git pull',
      'git revert HEAD',
    ]) {
      expect(afterCommit(event(command), at('origin/main').deps).code, command).toBe(2);
    }
    for (const command of ['git status', 'git add . && git status']) {
      expect(afterCommit(event(command), at('origin/main').deps), command).toEqual(nothing);
    }
  });

  it('answers nothing for what is not a Bash command, and when the commits are fine', () => {
    expect(afterCommit(event('git commit -m x', 'Read'), at('origin/main').deps)).toEqual(nothing);
    expect(afterCommit(JSON.stringify({ tool_name: 'Bash' }), at('origin/main').deps)).toEqual(nothing);
    const fine = at('origin/main');
    fine.deps.sh = (command, args) => (args[0] === 'log' ? '' : at('origin/main').deps.sh(command, args));
    expect(afterCommit(event('git commit -m x'), fine.deps)).toEqual(nothing);
  });
});

describe('hook.ts as a command', () => {
  const script = fileURLToPath(new URL('./hook.ts', import.meta.url));
  const bad = `${'a'.repeat(40)}\x1f\x1fD\x1fd@e.f\x1f${'A'.repeat(73)}\n\nWhy.\n\x1e`;

  /** Runs the script with `event` on stdin, and `git` answering as in a checkout of branch `feature`. */
  async function runWith(event: unknown, args: string[]) {
    const { runAsScript } = await import('../lib/test-script.ts');
    const dir = mkdtempSync(path.join(tmpdir(), 'hook-'));
    const input = path.join(dir, 'event.json');
    writeFileSync(input, JSON.stringify(event));
    const errors: string[] = [];
    const spy = vi.spyOn(console, 'error').mockImplementation((line: string) => {
      errors.push(line);
    });
    // `enter` moves the process into the command's checkout; a worker (Stryker's pool) can't chdir.
    const chdir = vi.spyOn(process, 'chdir').mockImplementation(() => {});
    vi.doMock('node:fs', async (original) => ({
      ...(await original<typeof import('node:fs')>()),
      readFileSync: (file: unknown, ...rest: unknown[]) =>
        (readFileSyncReal as (...a: unknown[]) => unknown)(file === 0 ? input : file, ...rest),
    }));
    vi.doMock('./describe.ts', async (original) => ({
      ...(await original<typeof import('./describe.ts')>()),
      sh: (command: string, args: string[]) => {
        const key = `${command} ${args.join(' ')}`;
        if (key === 'git rev-parse --abbrev-ref HEAD') return 'feature\n';
        if (key === 'git symbolic-ref --short refs/remotes/origin/HEAD') return 'origin/main\n';
        if (args[0] === 'log') return bad;
        throw new Error(`unexpected ${key}`);
      },
    }));
    try {
      return { code: await runAsScript(script, args, {}), errors };
    } finally {
      vi.doUnmock('node:fs');
      vi.doUnmock('./describe.ts');
      spy.mockRestore();
      chdir.mockRestore();
    }
  }
  const bash = (command: string) => ({ tool_name: 'Bash', tool_input: { command } });

  it('says nothing and exits 0 for what it has nothing to say about', async () => {
    expect(await runWith({ tool_name: 'Read', tool_input: {} }, [])).toEqual({
      code: 0,
      errors: [],
    });
    expect(await runWith({ tool_name: 'Read', tool_input: {} }, ['--after'])).toEqual({
      code: 0,
      errors: [],
    });
  });

  it('prints a block on stderr and exits 2', async () => {
    const held = await runWith(bash('git commit -qm x && git push'), []);
    expect(held.code).toBe(2);
    expect(held.errors).toHaveLength(1);
    expect(held.errors[0]).toMatch(/^Preflight: this command changes HEAD and pushes in one go/);
  });

  it('with --after, checks the commits just written', async () => {
    const after = await runWith(bash('git commit -qm x'), ['--after']);
    expect(after.code).toBe(2);
    expect(after.errors).toHaveLength(1);
    expect(after.errors[0]).toMatch(/^Commit messages: CI would fail these commits/);
    // Without --after, the same command is no push and no call: nothing to say.
    expect(await runWith(bash('git commit -qm x'), [])).toEqual({ code: 0, errors: [] });
  });
});

const { readFileSync: readFileSyncReal } = await vi.importActual<typeof import('node:fs')>('node:fs');

describe('the git verbs that move HEAD, and those that write commits', () => {
  const moves = (command: string) => pushing(`${command} && git push`, checkout())?.moves;
  const MOVING = ['commit', 'rebase', 'merge', 'reset', 'cherry-pick', 'am', 'pull', 'checkout', 'switch', 'revert'];
  const WRITING = ['commit', 'rebase', 'cherry-pick', 'am', 'merge', 'pull', 'revert'];

  it('moves HEAD for each of its verbs, however the git command is spelled', () => {
    for (const verb of MOVING) {
      expect(moves(`git ${verb}`)).toBe(true);
      expect(moves(`git  ${verb}`)).toBe(true);
      expect(moves(`git -C /a/b ${verb}`)).toBe(true);
      expect(moves(`git -C  /a/b  ${verb}`)).toBe(true);
      expect(moves(`git -C x ${verb}`)).toBe(true);
      expect(moves(`git -c a.b=c ${verb}`)).toBe(true);
      expect(moves(`git --no-pager ${verb}`)).toBe(true);
      expect(moves(`git -p -q ${verb}`)).toBe(true);
      expect(moves(`git -C /a -p ${verb}`)).toBe(true);
      expect(moves(`git ${verb}x`)).toBe(false);
      expect(moves(`xgit ${verb}`)).toBe(false);
    }
    expect(moves('git status')).toBe(false);
    expect(moves('git -C /a status')).toBe(false);
    expect(moves('git -C commit')).toBe(false);
  });

  it('writes commits for each of its verbs, and not for reset, checkout or switch', () => {
    for (const verb of [...MOVING, 'status']) {
      const writes = WRITING.includes(verb);
      const at = (command: string) => workDir(command, '/start');
      const want = (target: string) => (writes ? target : '/start');
      expect(at(`git -C /a/b ${verb}`)).toBe(want('/a/b'));
      expect(at(`git -C /a/b  ${verb}`)).toBe(want('/a/b'));
      expect(at(`git -C x ${verb}`)).toBe(want('/start/x'));
      expect(at(`git -C /ab  -p ${verb}`)).toBe(want('/ab'));
      expect(at(`git  -C /a/b ${verb}`)).toBe(want('/a/b'));
      expect(at(`git -C /a/b ${verb}x`)).toBe('/start');
      expect(at(`xgit -C /a/b ${verb}`)).toBe('/start');
    }
  });
});
