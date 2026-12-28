import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe as suite, expect, it, vi } from 'vitest';
import { describe, localCommits, localCompare, main } from './describe.ts';
import { copyInto, NO_TIDYING } from '../lib/test-copy.ts';
import { changes, gitHubIo } from '../pr-changes/run.ts';
import type { Api } from '../lib/comment.ts';
import { BODY, at, block, env, github, head } from './test-describe.ts';

const git = (cwd: string, ...args: string[]) =>
  execFileSync(
    'git',
    ['-c', 'user.name=Dev', '-c', 'user.email=dev@example.com', '-c', 'commit.gpgsign=false', ...NO_TIDYING, ...args],
    { cwd, env, encoding: 'utf8' },
  ).trim();

/**
 * A checkout with one commit on `main`, on its own branch `feature`, with a bare clone as origin.
 */
function repo() {
  const root = mkdtempSync(path.join(tmpdir(), 'describe-'));
  copyInto(root, 'origin and work', (made) => {
    const work = path.join(made, 'work');
    mkdirSync(work);
    git(work, 'init', '-q', '--template=', '-b', 'main');
    writeFileSync(path.join(work, 'a.txt'), 'one\n');
    git(work, 'add', 'a.txt');
    git(work, 'commit', '-q', '-m', 'First');
    git(made, 'clone', '-q', '--template=', '--bare', 'work', 'origin.git');
    // The clone's own origin, a path in this folder, which the copies don't share.
    git(path.join(made, 'origin.git'), 'remote', 'remove', 'origin');
    git(work, 'remote', 'add', 'origin', 'https://github.com/o/r.git');
    git(work, 'config', 'url.../origin.git.insteadOf', 'https://github.com/o/r.git');
    git(work, 'fetch', '-q', 'origin');
    git(work, 'checkout', '-q', '-b', 'feature');
  });
  return path.join(root, 'work');
}

const commit = (work: string, file: string, text: string, message: string, ...extra: string[]) => {
  writeFileSync(path.join(work, file), text);
  git(work, 'add', file);
  git(work, ...extra, 'commit', '-q', '-m', message);
  return head(work);
};

suite('localCommits', () => {
  it('lists the branch oldest first with its files, and tells bots and merges apart', () => {
    const work = repo();
    const one = commit(work, 'b.txt', 'x\ny\n', 'Add b');
    const bot = commit(
      work,
      'c.txt',
      'z\n',
      'Bot change',
      '-c',
      'user.name=dependabot[bot]',
      '-c',
      'user.email=1+dependabot[bot]@users.noreply.github.com',
    );
    const found = localCommits(at(work), 'origin/main');
    expect(found.map((c) => [c.sha, c.subject, c.bot, c.parents])).toEqual([
      [one, 'Add b', false, 1],
      [bot, 'Bot change', true, 1],
    ]);
    expect(found[0].files).toEqual([{ path: 'b.txt', added: 2, removed: 0 }]);
  });
});

suite('localCompare', () => {
  it('compares two heads the way GitHub does, and gives up on one it lacks', () => {
    const work = repo();
    const first = commit(work, 'b.txt', 'x\n', 'Add b');
    const second = commit(work, 'c.txt', 'y\n', 'Add c');
    const run = (c: 'git' | 'gh', a: string[]) =>
      execFileSync(c, a, { cwd: work, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    expect(localCompare(run, first, second)).toMatchObject({ status: 'ahead', shas: [second] });
    expect(localCompare(run, second, second)).toEqual({ status: 'identical', behindBy: 0, base: second, shas: [] });
    expect(localCompare(run, 'f'.repeat(40), second)).toBeNull();
    git(work, 'checkout', '-q', '-b', 'other', first);
    const side = commit(work, 'd.txt', 'w\n', 'Add d');
    expect(localCompare(run, second, side)).toMatchObject({ status: 'diverged', behindBy: 1 });
  });
});

suite('describe', () => {
  it('fills a first description: the commit under change 1, with the next free PR number', async () => {
    const work = repo();
    const sha = commit(work, 'b.txt', 'x\n', 'Add b');
    const out = await describe(BODY, { sh: at(work), api: github(null), log: () => {} });
    expect(out.body).toContain(`**1. Add b** [\`${sha.slice(0, 7)}\`](https://github.com/o/r/commit/${sha})`);
    expect(out.body).toContain('https://github.com/o/r/pull/42/files#diff-');
    expect(out.todo).toEqual([]);
  });

  it("keeps the owner's tick of the Screens approved box, and an open box open, when it writes", async () => {
    const work = repo();
    commit(work, 'b.txt', 'x\n', 'Add b');
    for (const mark of ['x', ' ']) {
      const box = `- [${mark}] **You:** Screens approved`;
      const out = await describe(BODY.replace('Nothing to do.', box), {
        sh: at(work),
        api: github(null),
        log: () => {},
      });
      expect(out.body).toContain(box);
    }
  });

  it("writes the Revisions frame for the new head of a PR that already has one, and says the row is the author's", async () => {
    const work = repo();
    const first = commit(work, 'b.txt', 'x\n', 'Add b');
    const body = BODY.replace(
      '<!-- pr-changes:revisions -->\n',
      `<!-- pr-changes:revisions -->\n## Revisions\n\n<details open>\n<summary><b>👉 <a href="https://github.com/o/r/commit/${first}"><code>${first.slice(0, 7)}</code></a></b> (current) · Opened</summary>\n\n| What changed | Why |\n| --- | --- |\n| **Opened.** The first change | It is the goal |\n\n</details>\n`,
    );
    const second = commit(work, 'c.txt', 'y\n', 'Add c');
    const out = await describe(body, {
      sh: at(work),
      api: github({ number: 7, head: first }),
      log: () => {},
    });
    expect(out.body).toContain(`/commit/${second}`);
    expect(out.body).toContain(`compare/${first}...${second}`);
    expect(out.todo.join('\n')).toMatch(/fill Revisions' current revision/);
  });
});

suite('main', () => {
  it('prints its usage with no file, and writes the file, exiting 1 while the author has words to write', async () => {
    const work = repo();
    commit(work, 'b.txt', 'x\n', 'Add b');
    const file = path.join(work, 'body.md');
    const lines: string[] = [];
    expect(await main([], { log: (l) => lines.push(l) })).toBe(2);
    writeFileSync(file, BODY.replace('- Why it matters.\n', ''));
    const code = await main([file], {
      sh: at(work),
      api: github(null),
      log: (l) => lines.push(l),
    });
    expect(code).toBe(1);
    expect(readFileSync(file, 'utf8')).toContain('**1. Add b**');
    expect(lines.join('\n')).toMatch(/still to do[\s\S]*under change 1, write why/);
  });

  it('exits 0 for a description with nothing left to do', async () => {
    const work = repo();
    commit(work, 'b.txt', 'x\n', 'Add b');
    const file = path.join(work, 'body.md');
    writeFileSync(file, BODY);
    expect(await main([file], { sh: at(work), api: github(null), log: () => {} })).toBe(0);
  });
});

suite('describe, run again before a push', () => {
  it('gives one new revision for one push, whatever was run for a commit since amended', async () => {
    const work = repo();
    const first = commit(work, 'b.txt', 'x\n', 'Add b');
    const pull = { number: 7, head: first };
    const body = BODY.replace('<!-- pr-changes:revisions -->\n<!-- /pr-changes:revisions -->', block({ sha: first }));
    const second = commit(work, 'c.txt', 'y\n', 'Add c');
    const once = await describe(body, { sh: at(work), api: github(pull), log: () => {} });
    expect(once.body).toContain(`/commit/${second}`);
    // The commit is amended and describe runs again, on what it wrote before.
    writeFileSync(path.join(work, 'c.txt'), 'z\n');
    git(work, 'add', 'c.txt');
    git(work, 'commit', '-q', '--amend', '-m', 'Add c, better');
    const third = head(work);
    const again = await describe(once.body, { sh: at(work), api: github(pull), log: () => {} });
    const fresh = await describe(body, { sh: at(work), api: github(pull), log: () => {} });
    expect(again.body).not.toContain(second);
    expect(again.body).toContain(`/commit/${third}`);
    expect(again.body.match(/<details/g)).toHaveLength(2);
    expect(again.body.match(/\(current\)/g)).toHaveLength(1);
    expect(again.body).toBe(fresh.body);
  });
});

suite('describe and CI', () => {
  it('fill a change the same way, apart from the counts CI draws as pictures', async () => {
    const work = repo();
    const sha = commit(work, 'b.txt', 'x\ny\n', 'Add b');
    const local = await describe(BODY, { sh: at(work), api: github(null), log: () => {} });
    // The same commit as GitHub's API gives it.
    const api: Api = (_method, route) => {
      if (route === 'repos/o/r/issues/42') return { body: BODY };
      if (route.startsWith('repos/o/r/pulls/42/commits')) {
        return [
          {
            sha,
            commit: { message: 'Add b' },
            parents: [{}],
            author: { login: 'dev' },
            committer: { login: 'dev' },
          },
        ];
      }
      if (route.startsWith(`repos/o/r/commits/${sha}`)) {
        return { files: [{ filename: 'b.txt', additions: 2, deletions: 0 }] };
      }
      throw new Error(`unexpected ${route}`);
    };
    let written = '';
    const io = gitHubIo({ api, repo: 'o/r', number: 42, log: () => {} });
    await changes(
      {
        ...io,
        write: (text) => {
          written = text;
        },
      },
      { repo: 'o/r', number: 42 },
    );
    expect(written).not.toBe('');
    expect(local.body).toBe(written);
  });
});

suite('localCompare, a head behind', () => {
  it('says behind when the new head is an ancestor of the old one, and diverged otherwise', () => {
    const work = repo();
    const first = commit(work, 'b.txt', 'x\n', 'Add b');
    const second = commit(work, 'c.txt', 'y\n', 'Add c');
    expect(localCompare(at(work), second, first)).toMatchObject({
      status: 'behind',
      behindBy: 1,
      base: first,
      shas: [],
    });
  });
});

suite('describe, what it asks of git and GitHub', () => {
  it('asks GitHub for the branch by its name, without the newline git ends it with', async () => {
    const work = repo();
    commit(work, 'b.txt', 'x\n', 'Add b');
    const asked: string[] = [];
    const api: Api = (method, route) => {
      asked.push(route);
      return github(null)(method, route);
    };
    await describe(BODY, { sh: at(work), api, log: () => {} });
    expect(asked[0]).toBe('repos/o/r/pulls?state=open&head=o%3Afeature');
  });

  it('writes no Revisions row for a PR a bot opened', async () => {
    const work = repo();
    const first = commit(work, 'b.txt', 'x\n', 'Add b');
    const body = BODY.replace('<!-- pr-changes:revisions -->\n<!-- /pr-changes:revisions -->', block({ sha: first }));
    commit(work, 'c.txt', 'y\n', 'Add c');
    const api: Api = (method, route) => {
      const answer = github({ number: 7, head: first })(method, route);
      return route.includes('/pulls?')
        ? (answer as { user: { login: string } }[]).map((p) => ({
            ...p,
            user: { login: 'dependabot[bot]' },
          }))
        : answer;
    };
    const out = await describe(body, { sh: at(work), api, log: () => {} });
    expect(out.body).not.toContain(`compare/${first}`);
    expect(out.body.match(/<details/g)).toHaveLength(1);
  });

  it('says a revision is no longer on the PR only when none of its commits is', async () => {
    const work = repo();
    const base = head(work);
    const one = commit(work, 'b.txt', 'x\n', 'Add b');
    git(work, 'reset', '-q', '--hard', base);
    const two = commit(work, 'c.txt', 'y\n', 'Add c');
    git(work, 'reset', '-q', '--hard', base);
    const three = commit(work, 'd.txt', 'z\n', 'Add d');
    const api: Api = (method, route) =>
      route.includes('/timeline')
        ? [
            { event: 'head_ref_force_pushed', commit_id: one },
            { event: 'head_ref_force_pushed', commit_id: two },
          ]
        : github({ number: 7, head: two })(method, route);
    const out = await describe(BODY, { sh: at(work), api, log: () => {} });
    expect(out.body).toContain(`compare/${one}...${two}`);
    expect(out.body).toContain(`compare/${two}...${three}`);
    expect(out.body.match(/\(none of its commits is on the PR now\)/g)).toHaveLength(1);
    expect(out.body).toMatch(new RegExp(`${two.slice(0, 7)}[^\\n]*none of its commits is on the PR now`));
  });

  it('asks for the pushed head only when the PR has one other than HEAD', async () => {
    const work = repo();
    const first = commit(work, 'b.txt', 'x\n', 'Add b');
    const same = await describe(BODY, {
      sh: at(work),
      api: github({ number: 7, head: first }),
      log: () => {},
    });
    const none = await describe(BODY, { sh: at(work), api: github(null), log: () => {} });
    commit(work, 'c.txt', 'y\n', 'Add c');
    const moved = await describe(BODY, {
      sh: at(work),
      api: github({ number: 7, head: first }),
      log: () => {},
    });
    expect(same.todo).not.toEqual(moved.todo);
    expect(none.todo).toEqual(same.todo);
  });
});

suite('main, its usage and its words', () => {
  it('says the file is in the shared shape when nothing is left', async () => {
    const work = repo();
    commit(work, 'b.txt', 'x\n', 'Add b');
    const file = path.join(work, 'body.md');
    writeFileSync(file, BODY);
    const lines: string[] = [];
    await main([file], { sh: at(work), api: github(null), log: (l) => lines.push(l) });
    expect(lines.at(-1)).toBe(`describe: ${file} is written and in the shared shape.`);
    expect(lines).toHaveLength(2);
  });

  it('logs to the console when given no log', async () => {
    const work = repo();
    commit(work, 'b.txt', 'x\n', 'Add b');
    const file = path.join(work, 'body.md');
    writeFileSync(file, BODY);
    const seen: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((line: string) => {
      seen.push(line);
    });
    try {
      await main([file], { sh: at(work), api: github(null) });
    } finally {
      spy.mockRestore();
    }
    expect(seen).toContain(`describe: ${file} is written and in the shared shape.`);
  });
});

suite('describe, more', () => {
  it('counts only its own commits as changes, leaving out bots and merges', async () => {
    const work = repo();
    const base = head(work);
    const own = commit(work, 'b.txt', 'x\n', 'Add b');
    git(work, 'checkout', '-q', '-b', 'side', base);
    commit(
      work,
      'c.txt',
      'z\n',
      'Bot change',
      '-c',
      'user.name=ci[bot]',
      '-c',
      'user.email=1+ci[bot]@users.noreply.github.com',
    );
    git(work, 'checkout', '-q', 'feature');
    git(work, 'merge', '-q', '--no-ff', '--no-gpg-sign', '-m', 'Merge side', 'side');
    const out = await describe(BODY, { sh: at(work), api: github(null), log: () => {} });
    expect(out.body).not.toContain('⚠️');
    expect(out.body).toContain(`/commit/${own}`);
    expect(out.todo).toEqual([]);
  });

  it('keeps the revision of the PR’s head and of HEAD, so running again changes nothing', async () => {
    const work = repo();
    const first = commit(work, 'b.txt', 'x\n', 'Add b');
    const body = BODY.replace(
      '<!-- pr-changes:revisions -->\n<!-- /pr-changes:revisions -->',
      block({ sha: first }, { sha: 'a'.repeat(40) }),
    );
    // The PR's head is the newest revision: nothing is dropped, though HEAD is another.
    commit(work, 'c.txt', 'y\n', 'Add c');
    const once = await describe(body, {
      sh: at(work),
      api: github({ number: 7, head: first }),
      log: () => {},
    });
    expect(once.body).toContain(`/commit/${first}`);
    expect(once.body).toContain('a'.repeat(7));
    const again = await describe(once.body, {
      sh: at(work),
      api: github({ number: 7, head: first }),
      log: () => {},
    });
    expect(again.body).toBe(once.body);
  });

  it('asks the description check about a head that moved only when the PR has another', async () => {
    const work = repo();
    const first = commit(work, 'b.txt', 'x\n', 'Add b');
    const torn = BODY.replace(
      '<!-- /pr-changes:revisions -->',
      '<!-- /pr-changes:revisions -->\n\n<!-- pr-changes:revisions -->\n<!-- /pr-changes:revisions -->',
    );
    const same = await describe(torn, {
      sh: at(work),
      api: github({ number: 7, head: first }),
      log: () => {},
    });
    expect(same.todo.join('\n')).not.toContain('keep exactly one');
    commit(work, 'c.txt', 'y\n', 'Add c');
    const moved = await describe(torn, {
      sh: at(work),
      api: github({ number: 7, head: first }),
      log: () => {},
    });
    expect(moved.todo.join('\n')).toContain('keep exactly one');
  });
});
