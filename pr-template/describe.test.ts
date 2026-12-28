import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe as suite, expect, it, vi } from 'vitest';
import { describe, dropUnpushed, findPull, localCommits, main, parseNumstat, repoOf, restoreRows } from './describe.ts';
import { runAsScript } from '../lib/test-script.ts';
import { BODY, block, github } from './test-describe.ts';

// body.ts is loaded here, outside any test, so every later fresh import gets this copy. Run inside a
// test, its module-level patterns would count as that test's alone to Stryker, not body.ts's tests.
const body = await vi.importActual<typeof import('./body.ts')>('./body.ts');
vi.doMock('./body.ts', () => body);

suite('repoOf', () => {
  it('reads the repository from any remote', () => {
    expect(repoOf('https://github.com/jbhirsh/ci.git\n')).toBe('jbhirsh/ci');
    expect(repoOf('git@github.com:jbhirsh/ci.git')).toBe('jbhirsh/ci');
    expect(repoOf('http://local_proxy@127.0.0.1:44021/git/jbhirsh/BoardGames')).toBe('jbhirsh/BoardGames');
    expect(repoOf('')).toBeNull();
  });
});

suite('parseNumstat', () => {
  it('reads files, binary files and renames', () => {
    const out = '3\t1\ta.txt\x00-\t-\timg.png\x005\t0\t\x00old.txt\x00new.txt\x00';
    expect(parseNumstat(out)).toEqual([
      { path: 'a.txt', added: 3, removed: 1 },
      { path: 'img.png', added: 0, removed: 0 },
      { path: 'new.txt', added: 5, removed: 0 },
    ]);
    expect(parseNumstat('')).toEqual([]);
  });
});

suite('findPull', () => {
  it('finds the open PR of a branch, or none', () => {
    expect(findPull(github({ number: 7, head: 'abc' }), 'o/r', 'feature')).toEqual({
      number: 7,
      base: 'main',
      head: 'abc',
      author: 'jbhirsh',
    });
    expect(findPull(github(null), 'o/r', 'feature')).toBeNull();
  });
});

suite('describe', () => {
  it("refuses a checkout whose origin it can't read", async () => {
    await expect(
      describe(BODY, {
        sh: () => '',
        api: github(null),
        log: () => {},
      }),
    ).rejects.toThrow(/repository/);
  });
});

suite('dropUnpushed and restoreRows', () => {
  const a = 'a'.repeat(40);
  const b = 'b'.repeat(40);
  const c = 'c'.repeat(40);

  it('takes out the newest revision when its head is neither of the kept ones, keeping its rows', () => {
    const body = `text\n${block({ sha: c, rows: ['| mine | why |'] }, { sha: a })}\nmore`;
    const out = dropUnpushed(body, 'o/r', [a, b]);
    expect(out.rows).toEqual(['| mine | why |']);
    expect(out.body).not.toContain(c);
    expect(out.body).toContain(`<summary><b>👉 <a href="https://github.com/o/r/commit/${a}">`);
    expect(out.body.startsWith('text\n')).toBe(true);
    expect(out.body.endsWith('\nmore')).toBe(true);
  });

  it('leaves a description alone when the newest head is kept, or there is one revision, or no block', () => {
    const kept = `x\n${block({ sha: b }, { sha: a })}`;
    expect(dropUnpushed(kept, 'o/r', [b])).toEqual({ body: kept, rows: [] });
    const single = block({ sha: c });
    expect(dropUnpushed(single, 'o/r', [a])).toEqual({ body: single, rows: [] });
    expect(dropUnpushed('nothing', 'o/r', [a])).toEqual({ body: 'nothing', rows: [] });
  });

  it('marks only the newest of the revisions left as current', () => {
    const out = dropUnpushed(block({ sha: c }, { sha: b }, { sha: a }), 'o/r', [b, a]);
    expect(out.body.match(/👉/g)).toHaveLength(1);
    expect(out.body.match(/\(current\)/g)).toHaveLength(1);
  });

  it('leaves the block as it was written when there are no rows to put', () => {
    const loose = block({ sha: b, rows: ['|  |  |'] }).replace('\n<!-- /pr-changes', '\n\n\n<!-- /pr-changes');
    expect(restoreRows(loose, 'o/r', b, [])).toBe(loose);
  });

  it("puts rows into the head's revision only while it has none", () => {
    const empty = block({ sha: b, rows: ['|  |  |'] }, { sha: a });
    const out = restoreRows(`${empty}`, 'o/r', b, ['| kept | why |']);
    expect(out).toContain('| kept | why |');
    expect(restoreRows(empty, 'o/r', b, [])).toBe(empty);
    expect(restoreRows(empty, 'o/r', c, ['| kept | why |'])).toBe(empty);
    const filled = block({ sha: b }, { sha: a });
    expect(restoreRows(filled, 'o/r', b, ['| kept | why |'])).toBe(filled);
    expect(restoreRows('nothing', 'o/r', b, ['| kept | why |'])).toBe('nothing');
  });
});

/** A `Sh` answering from a table, for the parts of `describe` that don't need a repository. */
const stub =
  (answers: Record<string, string>): Parameters<typeof localCommits>[0] =>
  (command, args) => {
    const key = `${command} ${args.join(' ')}`;
    for (const [prefix, out] of Object.entries(answers)) if (key.startsWith(prefix)) return out;
    throw new Error(`unexpected ${key}`);
  };

const record = (...fields: string[]) => `${fields.join('\x1f')}\x1e`;

suite('parseNumstat, only whole records', () => {
  it('reads a record from its start, and the path to the end', () => {
    expect(parseNumstat('junk 1\t2\tx\0')).toEqual([]);
    expect(parseNumstat('1\t2\ta\tb\nc\0')).toEqual([{ path: 'a\tb\nc', added: 1, removed: 2 }]);
  });
});

suite('localCommits, from the log', () => {
  const diff = { 'git diff-tree': '1\t0\tf.txt\0' };
  const run = (log: string) => localCommits(stub({ 'git log': log, ...diff }), 'origin/main');

  it('counts the parents of a root commit as none and of others by their spaces', () => {
    const found = run(
      record('r', '', 'Dev', 'd@x', 'Dev', 'd@x', 'Root') +
        record('p', ' a  b ', 'Dev', 'd@x', 'Dev', 'd@x', 'Two') +
        record('q', 'a', 'Dev', 'd@x', 'Dev', 'd@x', 'One'),
    );
    expect(found.map((c) => [c.sha, c.parents])).toEqual([
      ['r', 0],
      ['p', 2],
      ['q', 1],
    ]);
  });

  it('reads no files for a merge, and the files of any other commit', () => {
    const found = run(
      record('m', 'a b', 'Dev', 'd@x', 'Dev', 'd@x', 'Merge') + record('n', 'a', 'Dev', 'd@x', 'Dev', 'd@x', 'Plain'),
    );
    expect(found[0].files).toEqual([]);
    expect(found[1].files).toEqual([{ path: 'f.txt', added: 1, removed: 0 }]);
  });

  it('calls a commit a bot by its author, or by its committer when the author has no name', () => {
    const found = run(
      record('1', 'a', 'x[bot]', 'e@x', 'Dev', 'd@x', 's') +
        record('2', 'a', 'Dev', '1+x[bot]@users.noreply', 'Dev', 'd@x', 's') +
        record('3', 'a', '', 'e@x', 'ci[bot]', 'd@x', 's') +
        record('4', 'a', '', 'e@x', 'Dev', '1+ci[bot]@users.noreply', 's') +
        record('5', 'a', 'Dev', 'e@x', 'ci[bot]', 'd@x', 's') +
        record('6', 'a', '', 'e@x', 'Dev', 'd@x', 's') +
        record('7', 'a', 'Dev', 'e@x', 'Dev', 'd@x', 's'),
    );
    expect(found.map((c) => c.bot)).toEqual([true, true, true, true, false, false, false]);
  });
});

suite('dropUnpushed and restoreRows, in place', () => {
  const a = 'a'.repeat(40);
  const b = 'b'.repeat(40);
  const c = 'c'.repeat(40);
  const d = 'd'.repeat(40);

  /** A Revisions block in the old shape, whose revisions carry their own numbers. */
  const old = (...revs: [number, string][]) =>
    `<!-- pr-changes:revisions -->\n## Revisions\n\n| Rev | Head | What changed | Why |\n| --- | --- | --- | --- |\n${revs
      .map(
        ([n, sha], i) =>
          `| ${n}${i === revs.length - 1 ? ' (current)' : ''} | [\`${sha.slice(0, 7)}\`](https://github.com/o/r/commit/${sha}) | w${n} | y${n} |`,
      )
      .join('\n')}\n<!-- /pr-changes:revisions -->`;

  it('takes out the revision with the highest number, whatever its place', () => {
    const body = old([1, a], [3, c], [2, b]);
    const out = dropUnpushed(body, 'o/r', [a]);
    expect(out.rows).toEqual(['| w3 | y3 |']);
    expect(out.body).not.toContain(c);
    expect(out.body).toContain(b);
  });

  it('marks as current the highest-numbered of the revisions left, and no other', () => {
    const body = old([1, a], [4, d], [3, c], [2, b]);
    const out = dropUnpushed(body, 'o/r', [a]);
    expect(out.body).not.toContain(d);
    expect(out.body.match(/\(current\)/g)).toHaveLength(1);
    expect(out.body).toMatch(new RegExp(`\\(current\\)[^\\n]*${c.slice(0, 7)}|${c.slice(0, 7)}[^\\n]*\\(current\\)`));
  });

  it("writes no second heading when the description's own sits above the block", () => {
    const framed = (inner: string) => `## Revisions\n\n${inner}\n`;
    const inside = block({ sha: c, rows: ['| mine | why |'] }, { sha: a }).replace('## Revisions\n\n', '');
    const body = framed(inside);
    const out = dropUnpushed(body, 'o/r', [a]);
    expect(out.body.match(/## Revisions/g)).toHaveLength(1);
    const empty = framed(block({ sha: b, rows: ['|  |  |'] }, { sha: a }).replace('## Revisions\n\n', ''));
    const restored = restoreRows(empty, 'o/r', b, ['| kept | why |']);
    expect(restored.match(/## Revisions/g)).toHaveLength(1);
    expect(restored).toContain('| kept | why |');
  });

  it('keeps the text around the block, and the description’s line endings', () => {
    const empty = block({ sha: b, rows: ['|  |  |'] }, { sha: a });
    const crlf = `before\r\n${empty.replace(/\n/g, '\r\n')}\r\nafter`;
    const restored = restoreRows(crlf, 'o/r', b, ['| kept | why |']);
    expect(restored.startsWith('before\r\n<!-- pr-changes:revisions -->')).toBe(true);
    expect(restored.endsWith('<!-- /pr-changes:revisions -->\r\nafter')).toBe(true);
    expect(restored.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
    const dropped = dropUnpushed(
      `before\r\n${block({ sha: c, rows: ['| mine | why |'] }, { sha: a }).replace(/\n/g, '\r\n')}\r\nafter`,
      'o/r',
      [a],
    );
    expect(dropped.body.startsWith('before\r\n<!-- pr-changes:revisions -->')).toBe(true);
    expect(dropped.body.endsWith('<!-- /pr-changes:revisions -->\r\nafter')).toBe(true);
    expect(dropped.body.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
  });

  it('leaves a body whose rows are in its own spelling when there is nothing to put', () => {
    const odd = `x\n\n\n${block({ sha: b, rows: ['|  |  |'] }, { sha: a })}\n\n\ny`;
    expect(restoreRows(odd, 'o/r', b, [])).toBe(odd);
  });
});

suite('main, its usage and its words', () => {
  it('refuses more than one file, naming the usage', async () => {
    const errors: string[] = [];
    const spy = vi.spyOn(console, 'error').mockImplementation((line: string) => {
      errors.push(line);
    });
    try {
      expect(await main(['a.md', 'b.md'])).toBe(2);
      expect(await main([])).toBe(2);
    } finally {
      spy.mockRestore();
    }
    expect(errors).toEqual([
      'usage: node pr-template/describe.ts <description file>',
      'usage: node pr-template/describe.ts <description file>',
    ]);
  });
});

suite('describe.ts as a command', () => {
  const script = fileURLToPath(new URL('./describe.ts', import.meta.url));

  it('takes the file from the arguments after the script', async () => {
    const missing = path.join(mkdtempSync(path.join(tmpdir(), 'describe-')), 'none.md');
    await expect(runAsScript(script, [missing], {})).rejects.toThrow(/ENOENT/);
  });

  it('prints its usage and exits 2 with no file', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(await runAsScript(script, [], {})).toBe(2);
      expect(spy).toHaveBeenCalledWith('usage: node pr-template/describe.ts <description file>');
    } finally {
      spy.mockRestore();
    }
  });
});

suite('describe, more', () => {
  it('counts a parent field of spaces as no parent', () => {
    const run = (command: 'git' | 'gh', args: string[]) =>
      command === 'git' && args[0] === 'log' ? `r\x1f \x1fDev\x1fd@x\x1fDev\x1fd@x\x1fRoot\x1e` : '';
    expect(localCommits(run, 'origin/main')[0].parents).toBe(0);
  });

  it('keeps the heading of the Revisions block when the block holds it, and not twice', () => {
    const a = 'a'.repeat(40);
    const c = 'c'.repeat(40);
    const out = dropUnpushed(block({ sha: c }, { sha: a }), 'o/r', [a]);
    expect(out.body.match(/## Revisions/g)).toHaveLength(1);
    const kept = restoreRows(block({ sha: c, rows: ['|  |  |'] }, { sha: a }), 'o/r', c, ['| k | w |']);
    expect(kept.match(/## Revisions/g)).toHaveLength(1);
    const around = restoreRows(`before\n${block({ sha: c, rows: ['|  |  |'] }, { sha: a })}\nafter`, 'o/r', c, [
      '| k | w |',
    ]);
    expect(around.match(/before/g)).toHaveLength(1);
    expect(around.match(/after/g)).toHaveLength(1);
    expect(around.match(/pr-changes:revisions -->/g)).toHaveLength(2);
  });

  it('runs nothing when only imported', async () => {
    const { importOnly } = await import('../lib/test-script.ts');
    expect(await importOnly(fileURLToPath(new URL('./describe.ts', import.meta.url)))).toBeUndefined();
  });
});
