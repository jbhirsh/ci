import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  afterCommit,
  afterDescription,
  apiCall,
  checkoutOf,
  enter,
  pushOf,
  run,
  split,
  verdict,
  words,
  workDir,
} from './hook.ts';
import type { Deps } from './hook.ts';
import type { Deps as PreDeps } from './preflight.ts';

const GOOD =
  '## Goal\n\nx. Closes #1.\n\n**Example:** none, a sample.\n\n## Changes\n\n### 1. y\n\n<!-- pr-changes:change:1 -->\n[`abc1234`](https://x/commit/abc1234)\n<!-- /pr-changes:change:1 -->\n\n## Checklist\n\n## Revisions\n';
const BAD = '## Goal\n\nOnly this.';
const HEAD = 'a'.repeat(40);
const OLD = 'b'.repeat(40);

/** A checkout of o/r on branch `feature`, whose PR 7 has the given body and head. */
function deps(
  over: {
    body?: string;
    head?: string;
    pull?: boolean;
    files?: Record<string, string>;
    /** the PR's head is not behind this checkout's HEAD */
    behind?: boolean;
  } = {},
): Deps {
  const { body = GOOD, head = OLD, pull = true, files = {} } = over;
  return {
    sh: (command, args) => {
      const key = `${command} ${args.join(' ')}`;
      if (key === 'git config --get remote.origin.url') return 'https://github.com/o/r.git\n';
      if (key === 'git rev-parse --abbrev-ref HEAD') return 'feature\n';
      if (key === 'git rev-parse HEAD') return `${HEAD}\n`;
      if (key.startsWith('git merge-base --is-ancestor')) {
        if (over.behind) throw new Error('not an ancestor');
        return '';
      }
      throw new Error(`unexpected ${key}`);
    },
    api: (_method, route) => {
      if (route.includes('/pulls?')) {
        return pull ? [{ number: 7, base: { ref: 'main' }, head: { sha: head }, user: { login: 'j' } }] : [];
      }
      if (route === 'repos/o/r/pulls/7') return { body, head: { ref: 'feature', sha: head } };
      if (route === 'repos/o/r/pulls/8') throw new Error('HTTP 404');
      throw new Error(`unexpected ${route}`);
    },
    read: (file) => files[file] ?? null,
  };
}

describe('words', () => {
  it('drops a backslash-newline, as the shell does', () => {
    expect(words('gh api \\\n  repos/o/r/pulls \\\n  -f body=x').map((w) => w.text)).toEqual([
      'gh',
      'api',
      'repos/o/r/pulls',
      '-f',
      'body=x',
    ]);
  });

  it('takes quotes off and marks a word the shell would expand', () => {
    expect(words(`gh api 'a b' "c \\"d\\"" e\\ f $X "$(y)" plain`)).toEqual([
      { text: 'gh', dynamic: false },
      { text: 'api', dynamic: false },
      { text: 'a b', dynamic: false },
      { text: 'c "d"', dynamic: false },
      { text: 'e f', dynamic: false },
      { text: '$X', dynamic: true },
      { text: '$(y)', dynamic: true },
      { text: 'plain', dynamic: false },
    ]);
    expect(words("-f ''")).toEqual([
      { text: '-f', dynamic: false },
      { text: '', dynamic: false },
    ]);
  });
});

describe('split', () => {
  it('splits a chain outside quotes and lifts out a heredoc', () => {
    expect(split("git add a && git commit -m 'x; y' ; git push | cat\ngit status").commands).toEqual([
      'git add a',
      "git commit -m 'x; y'",
      'git push',
      'cat',
      'git status',
    ]);
    expect(split('a || b').commands).toEqual(['a', 'b']);
    expect(split('echo "a\\" && b" && c').commands).toEqual(['echo "a\\" && b"', 'c']);
    const out = split('gh api x --input - <<\'JSON\'\n{"body": "a"}\nJSON\ngit push');
    expect(out.heredoc).toBe('{"body": "a"}');
    expect(out.commands).toEqual(['gh api x --input -', 'git push']);
  });
});

describe('apiCall', () => {
  const read = (file: string) => (file === 'body.md' ? 'FROM FILE' : null);

  it('finds a PR create with its body, from a field, a file, or a JSON input', () => {
    const create = apiCall("gh api repos/o/r/pulls -f title=T -f head=feature -f body='the body'", null, read);
    expect(create).toEqual({
      kind: 'create',
      repo: 'o/r',
      number: null,
      head: 'feature',
      body: 'the body',
    });
    expect(apiCall('gh api -X POST repos/o/r/pulls -F body=@body.md', null, read)?.body).toBe('FROM FILE');
    expect(apiCall('gh api repos/o/r/pulls -f body=@body.md', null, read)?.body).toBe('@body.md');
    expect(apiCall('gh api repos/o/r/pulls --input body.json', null, () => '{"body":"J"}')?.body).toBe('J');
    expect(apiCall('gh api repos/o/r/pulls --input -', '{"body":"H"}', read)?.body).toBe('H');
    expect(apiCall('gh api repos/o/r/pulls --input -', 'not json', read)?.body).toBeNull();
  });

  it('finds a PATCH of a PR or issue description, with the method written either way', () => {
    expect(apiCall('gh api -X PATCH repos/o/r/pulls/7 -f body=x', null, read)).toMatchObject({
      kind: 'edit',
      number: 7,
      body: 'x',
    });
    expect(apiCall('gh api -XPATCH repos/o/r/issues/7 -f body=x', null, read)?.number).toBe(7);
    expect(apiCall('gh api -X patch /repos/o/r/issues/7?x=1 -f body=x', null, read)?.kind).toBe('edit');
  });

  it('reads a body from `$(cat file)`, `@-` with a heredoc, and --method=PATCH', () => {
    expect(apiCall('gh api repos/o/r/pulls -f body="$(cat body.md)"', null, read)?.body).toBe('FROM FILE');
    expect(apiCall('gh api repos/o/r/pulls -F body=@-', 'HERE', read)?.body).toBe('HERE');
    expect(apiCall('gh api --method=PATCH repos/o/r/pulls/7 -f body=x', null, read)?.kind).toBe('edit');
  });

  it("can't read a body the shell expands, and ignores calls that aren't a PR's description", () => {
    expect(apiCall('gh api repos/o/r/pulls -f body="$(cat b)"', null, read)?.body).toBeNull();
    expect(apiCall('gh api repos/o/r/pulls --input "$F"', null, read)?.body).toBeNull();
    expect(apiCall('gh api repos/o/r/pulls', null, read)).toBeNull();
    expect(apiCall('gh api repos/o/r/pulls/7', null, read)).toBeNull();
    expect(apiCall('gh api repos/o/r/pulls/7/comments -f body=x', null, read)).toBeNull();
    expect(apiCall('gh api repos/o/r/issues -f body=x', null, read)).toBeNull();
    expect(apiCall('gh api -X PATCH repos/o/r/pulls', null, read)).toBeNull();
    expect(apiCall('gh api -H "A: b" --jq .x repos/o/r/pulls/7 -X PATCH -f body=x', null, read)?.kind).toBe('edit');
    expect(apiCall('gh pr create', null, read)).toBeNull();
    expect(apiCall('gh api', null, read)).toBeNull();
    expect(apiCall('git push', null, read)).toBeNull();
  });
});

describe('pushOf', () => {
  it('knows the plain push of the checked-out branch, and gives up on anything else', () => {
    expect(pushOf('git push')).toEqual({ branch: '', remote: null });
    expect(pushOf('git push -u origin HEAD')).toEqual({ branch: '', remote: 'origin' });
    expect(pushOf('git push --force-with-lease origin feature')).toEqual({
      branch: 'feature',
      remote: 'origin',
    });
    expect(pushOf('git push -o ci.skip origin')).toEqual({ branch: '', remote: 'origin' });
    expect(pushOf('git push origin HEAD:refs/heads/x')).toEqual({ branch: '', remote: 'origin' });
    expect(pushOf('git push origin feature:feature')).toEqual({
      branch: 'feature',
      remote: 'origin',
    });
    expect(pushOf('git push origin a:b:c')).toMatchObject({ branch: null });
    expect(pushOf('git push origin HEAD:$X')).toMatchObject({ branch: null });
    expect(pushOf('git push origin +feature')).toMatchObject({ branch: null });
    expect(pushOf('git push origin a b')).toMatchObject({ branch: null });
    expect(pushOf('git push --delete origin x')).toMatchObject({ branch: null });
    expect(pushOf('git push --tags')).toMatchObject({ branch: null });
    expect(pushOf('git push --dry-run')).toMatchObject({ branch: null });
    expect(pushOf('git push -n origin')).toMatchObject({ branch: null });
    expect(pushOf('git status')).toBeNull();
    expect(pushOf('git -C x push')).toMatchObject({ branch: '', remote: null });
    expect(pushOf('git -C x status')).toBeNull();
    expect(pushOf('echo git push')).toBeNull();
  });

  it('reads a push through its redirections and pipes as the plain push (ci#237)', () => {
    const plain = { branch: 'feature', remote: 'origin' };
    expect(pushOf('git push -u origin feature 2>&1')).toEqual(plain);
    expect(pushOf('git push -u origin feature >out.log 2>&1')).toEqual(plain);
    expect(pushOf('git push origin feature > out.log')).toEqual(plain);
    expect(pushOf('git push origin feature &>out.log')).toEqual(plain);
    expect(pushOf('git push 2>&1 origin feature')).toEqual(plain);
    expect(pushOf('git push origin feature 2>/dev/null')).toEqual(plain);
    expect(pushOf('git push origin a b 2>&1')).toMatchObject({ branch: null });
  });
});

describe('verdict', () => {
  it('lets a good create or edit through and blocks a bad one with CI’s fix-it list', () => {
    const create = (body: string) => `gh api repos/o/r/pulls -f head=feature -f body='${body}'`;
    expect(verdict(create(GOOD), deps())).toBeNull();
    const why = verdict(create(BAD), deps());
    expect(why).toContain("the description you are sending isn't in the shared shape yet");
    expect(why).toContain('add the heading `## Changes`');
    expect(why).toContain('pr-template/describe.ts');
    expect(verdict("gh api -X PATCH repos/o/r/issues/7 -f body='Only this'", deps())).toContain('add the heading');
    expect(verdict("gh api -X PATCH repos/o/r/pulls/7 -f body='Only this'", deps())).toContain('add the heading');
  });

  it('holds a description for the hard-to-read text it adds, once its shape passes', () => {
    const long = `${Array.from({ length: 21 }, () => 'word').join(' ')}.`;
    const worse = GOOD.replace('x. Closes', `x.\n\n${long}\n\nCloses`);
    const why = verdict(`gh api repos/o/r/pulls -f head=feature -f body='${worse}'`, deps());
    expect(why).toMatch(/^PR description: some of its text is hard to read, so it is held:\n {2}- Writing: "word /);
    expect(why).toMatch(
      /21 words, over 20.*\nFix it in a command of its own first, then send it again\. CI does not check this\.$/s,
    );
    const edit = `gh api -X PATCH repos/o/r/pulls/7 -f body='${worse}'`;
    expect(verdict(edit, deps({ head: HEAD }))).toContain('21 words, over 20');
    expect(verdict(edit, deps({ head: HEAD, body: `An older one.\n\n${long}` }))).toBeNull();
  });

  it('judges a description by the file as the same command writes it', () => {
    const send = `cat > body.md <<'EOF'\n${GOOD}\nEOF\ngh api repos/o/r/pulls -f head=feature -F body=@body.md`;
    expect(verdict(send, deps({ files: { 'body.md': BAD } }))).toBeNull();
    expect(verdict(send.replace(GOOD, BAD), deps({ files: { 'body.md': GOOD } }))).toContain('add the heading');
  });

  it('never lets a session tick New exceptions approved or No GIF needed either', () => {
    const create = (body: string) => `gh api repos/o/r/pulls -f head=feature -f body='${body}'`;
    for (const line of ['- [x] **You:** New exceptions approved', '- [x] **You:** No GIF needed: colour only']) {
      expect(verdict(create(`${GOOD}\n${line}`), deps())).toContain("owner's box ticked");
    }
    expect(verdict(create(`${GOOD}\n- [ ] **You:** New exceptions approved`), deps())).toBeNull();
  });

  it('never lets a session tick the Screens approved box, though it keeps the owner’s tick', () => {
    const box = (mark: string) => `${GOOD}\n- [${mark}] **You:** Screens approved`;
    const create = (body: string) => `gh api repos/o/r/pulls -f head=feature -f body='${body}'`;
    const edit = (body: string) => `gh api -X PATCH repos/o/r/pulls/7 -f body='${body}'`;
    // Open box: fine. Ticked on a create, or on an edit of an open one: refused.
    expect(verdict(create(box(' ')), deps())).toBeNull();
    expect(verdict(edit(box(' ')), deps({ body: box(' '), head: HEAD }))).toBeNull();
    for (const call of [create(box('x')), edit(box('x')), edit(box('X'))]) {
      const why = verdict(call, deps({ body: box(' ') }));
      expect(why).toContain('Screens approved');
      expect(why).toContain("owner's");
    }
    // Even through the issues route, and when the live description has no box at all.
    expect(verdict(`gh api -X PATCH repos/o/r/issues/7 -f body='${box('x')}'`, deps({ body: GOOD }))).toContain(
      'Screens approved',
    );
    // One more tick than the live description has, among several boxes.
    const two = (a: string, b: string) => `${box(a)}\n- [${b}] Screens approved`;
    expect(verdict(edit(two('x', 'x')), deps({ body: two('x', ' '), head: HEAD }))).toContain('Screens approved');
    // The owner ticked it: a regenerated description keeps the tick.
    expect(verdict(edit(box('x')), deps({ body: box('x'), head: HEAD }))).toBeNull();
    // An issue's description isn't a PR's.
    expect(verdict(`gh api -X PATCH repos/o/r/issues/8 -f body='${box('x')}'`, deps())).toBeNull();
  });

  it('holds a call written over several lines', () => {
    expect(verdict("gh api -X PATCH \\\n  repos/o/r/pulls/7 \\\n  -f body='Only this'", deps())).toContain(
      'add the heading',
    );
  });

  it('leaves a PR alone whose head this checkout has not pulled', () => {
    expect(verdict("gh api -X PATCH repos/o/r/pulls/7 -f body='x'", deps({ behind: true }))).toBeNull();
  });

  it("allows what it can't tell: an issue, another repo or branch, an unreadable body", () => {
    expect(verdict("gh api -X PATCH repos/o/r/issues/8 -f body='Only this'", deps())).toBeNull();
    expect(verdict("gh api -X PATCH repos/o/other/pulls/7 -f body='Only this'", deps())).toBeNull();
    expect(verdict("gh api repos/o/r/pulls -f head=other -f body='Only this'", deps())).toBeNull();
    expect(verdict('gh api repos/o/r/pulls -f body="$(cat b)"', deps())).toBeNull();
    expect(verdict('gh api repos/o/r/pulls/7/comments -f body=x', deps())).toBeNull();
    expect(verdict('ls', deps())).toBeNull();
  });
});

describe('run', () => {
  const event = (command: string, tool = 'Bash') => JSON.stringify({ tool_name: tool, tool_input: { command } });
  /** Preflight dependencies that fail the test if the hook reaches them. */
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

  it('exits 2 with the message for a block, and 0 for everything else', async () => {
    const blocked = await run(event("gh api repos/o/r/pulls -f body='Only this'"), deps(), never);
    expect(blocked.code).toBe(2);
    expect(blocked.message).toContain('add the heading');
    expect(await run(event('ls'), deps(), never)).toEqual({ code: 0, message: '' });
    expect(await run(event('ls', 'Read'), deps(), never)).toEqual({ code: 0, message: '' });
    expect((await run(JSON.stringify({ tool_name: 'Bash', tool_input: {} }), deps(), never)).code).toBe(0);
  });

  it('never blocks for a failure of its own, and says so', async () => {
    const out = await run('not json');
    expect(out.code).toBe(0);
    expect(out.message).toMatch(/^PR description hook skipped:/);
    const broken: Deps = {
      ...deps(),
      sh: () => {
        throw new Error('git is gone');
      },
    };
    expect(await run(event("gh api repos/o/r/pulls -f body='x'"), broken, never)).toEqual({
      code: 0,
      message: 'PR description hook skipped: git is gone',
    });
  });

  it('runs the preflight for a push of the checked-out branch, and only then', async () => {
    expect((await run(event('git push -u origin HEAD'), deps(), never)).message).toMatch(
      /^PR description hook skipped: preflight ran/,
    );
    // Redirected or piped, as an agent usually runs it, it is the same push (ci#237).
    for (const command of ['git push -u origin HEAD 2>&1', 'git push origin HEAD 2>&1 | tail -15'])
      expect((await run(event(command), deps(), never)).message).toMatch(/^PR description hook skipped: preflight ran/);
    // Another refspec or branch, and commands that push nothing, never reach it.
    for (const command of ['git push origin other', 'git push fork HEAD', 'git push --dry-run', 'git status'])
      expect(await run(event(command), deps(), never)).toEqual({ code: 0, message: '' });
  });

  it('holds a push that changes HEAD in the same command', async () => {
    const out = await run(event('git commit -qm x && git push'), deps(), never);
    expect(out.code).toBe(2);
    expect(out.message).toContain('Commit (or rebase) first');
  });
});

describe('afterCommit', () => {
  const event = (command: string) => JSON.stringify({ tool_name: 'Bash', tool_input: { command } });
  const log = (subject: string) => `${'a'.repeat(40)}\x1f\x1fD\x1fd@e.f\x1f${subject}\n\nWhy.\n\x1e`;
  const withLog = (out: string, branch = 'feature'): Deps => ({
    ...deps(),
    sh: (_cmd, args) => {
      if (args[0] === 'rev-parse') return branch;
      if (args[0] === 'symbolic-ref') return 'origin/main';
      if (args[0] === 'log') return out;
      return '';
    },
  });

  it('holds a commit whose subject is over 72 characters, right when it is written', () => {
    const out = afterCommit(event('git commit -m x'), withLog(log('A'.repeat(73))));
    expect(out.code).toBe(2);
    expect(out.message).toContain('subject is 73 characters; the limit is 72.');
    expect(afterCommit(event('git commit -m x'), withLog(log('A'.repeat(72)))).code).toBe(0);
  });

  it('only looks after a command that writes commits, on a branch', () => {
    const bad = withLog(log('A'.repeat(73)));
    expect(afterCommit(event('ls'), bad).code).toBe(0);
    expect(afterCommit(event('git rebase origin/main'), bad).code).toBe(2);
    expect(afterCommit(event('git commit -m x'), withLog(log('A'.repeat(73)), 'HEAD')).code).toBe(0);
    expect(afterCommit('not json', bad).code).toBe(0);
  });
});

describe('workDir', () => {
  it('stays in the session directory for a command that goes nowhere', () => {
    expect(workDir('git push', '/home/user')).toBe('/home/user');
  });

  it('follows a static cd, absolute or relative, in order', () => {
    expect(workDir('cd /home/user/ci && git push', '/home/user')).toBe('/home/user/ci');
    expect(workDir('cd ci; cd ../sift\ngit push', '/home/user')).toBe('/home/user/sift');
  });

  it('follows the -C of a git command that pushes or commits, and only of those', () => {
    expect(workDir('git -C BoardGames push', '/home/user')).toBe('/home/user/BoardGames');
    expect(workDir('git -C sift commit -m x', '/home/user')).toBe('/home/user/sift');
    expect(workDir('git -C sift status', '/home/user')).toBe('/home/user');
    expect(workDir('cd ci && git -C ../sift push', '/home/user')).toBe('/home/user/sift');
  });

  it("takes -C from the options before the verb, not from the verb's own arguments", () => {
    expect(workDir('git commit -C HEAD', '/home/user')).toBe('/home/user');
    expect(workDir('git commit --amend -C abc123', '/home/user/ci')).toBe('/home/user/ci');
    expect(workDir('git -c core.x=1 -C sift commit -m x', '/home/user')).toBe('/home/user/sift');
    expect(pushOf('git commit -C HEAD')).toBeNull();
    expect(pushOf('git -c a=b -C x push origin HEAD')).toMatchObject({ branch: '' });
  });

  it('leaves the directory where it was for a cd it cannot read', () => {
    expect(workDir('cd "$REPO" && git push', '/home/user')).toBe('/home/user');
    expect(workDir('cd - && git push', '/home/user')).toBe('/home/user');
    expect(workDir('cd && git push', '/home/user')).toBe('/home/user');
  });
});

describe('commands that move HEAD', () => {
  it('reads a git -C and other options before the verb, in linear time (CodeQL, ci#272)', () => {
    const hostile = `git ${'-C -! '.repeat(5000)}x`;
    const started = Date.now();
    expect(pushOf(hostile)).toBeNull();
    expect(afterCommit(JSON.stringify({ tool_name: 'Bash', tool_input: { command: hostile } })).code).toBe(0);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe('checkoutOf', () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'enter-')));
  const repo = path.join(root, 'app');
  mkdirSync(path.join(repo, 'src'), { recursive: true });
  execFileSync('git', ['init', '-q', repo]);
  const plain = path.join(root, 'plain');
  mkdirSync(plain);
  const event = (command: unknown, cwd?: string) => JSON.stringify({ tool_name: 'Bash', cwd, tool_input: { command } });

  it('is the repo a cd goes to, from a session that starts outside one', () => {
    expect(checkoutOf(event(`cd ${repo}/src && git push`, plain))).toBe(repo);
  });

  it('is the repo a pushing git -C names', () => {
    expect(checkoutOf(event(`git -C ${repo} push`, plain))).toBe(repo);
  });

  it("starts from the event's directory, and from the process's when it has none", () => {
    expect(checkoutOf(event('git push', repo))).toBe(repo);
    expect(checkoutOf(event('git push'))).toBe(checkoutOf(event('git push', process.cwd())));
  });

  it('is null outside a checkout, or for a command it cannot read', () => {
    expect(checkoutOf(event('git push', plain))).toBeNull();
    expect(checkoutOf(event(7, repo))).toBeNull();
    expect(checkoutOf('not json')).toBeNull();
  });

  it('leaves the process where it is when there is no checkout', () => {
    const here = process.cwd();
    const root = process.env.APP_ROOT;
    enter(event('git push', plain));
    expect(process.cwd()).toBe(here);
    expect(process.env.APP_ROOT).toBe(root);
  });
});

describe('afterDescription', () => {
  const event = (command: string, tool = 'Bash') => JSON.stringify({ tool_name: tool, tool_input: { command } });

  it('holds the live description that CI would fail, after a push or a description edit', () => {
    const bad = deps({ body: BAD, head: HEAD });
    const push = afterDescription(event('git push origin feature'), bad);
    expect(push.code).toBe(2);
    expect(push.message).toContain("isn't in the shared shape");
    expect(push.message).toContain('no new push needed');
    const edit = afterDescription(event('gh api -X PATCH repos/o/r/pulls/7 --input body.json'), bad);
    expect(edit.code).toBe(2);
    expect(afterDescription(event('gh api repos/o/r/pulls -f head=feature -f title=t'), bad).code).toBe(2);
  });

  it('holds a push of this branch to origin, however it is named and among other commands', () => {
    const bad = () => deps({ body: BAD, head: HEAD });
    expect(afterDescription(event('git push'), bad()).code).toBe(2);
    expect(afterDescription(event('git status && git push origin feature'), bad()).code).toBe(2);
    expect(afterDescription(event('ls && gh api -X PATCH repos/o/r/pulls/7 --input b.json'), bad()).code).toBe(2);
    expect(afterDescription(event('git push upstream feature'), bad()).code).toBe(0);
    expect(afterDescription(event('git push'), bad()).message).toContain('\n  - ');
  });

  it('asks for the Revisions markers after a push, which an edit alone does not', () => {
    const unmarked = () => deps({ body: GOOD, head: HEAD });
    expect(afterDescription(event('git push'), unmarked()).message).toContain('pr-changes:revisions');
    expect(afterDescription(event('gh api -X PATCH repos/o/r/pulls/7 --input b.json'), unmarked()).code).toBe(0);
  });

  it('passes a description in the shape, and says nothing about other commands', () => {
    const good = deps({ body: GOOD, head: HEAD });
    expect(afterDescription(event('git push'), deps({ body: BAD, head: HEAD, pull: false })).code).toBe(0);
    expect(afterDescription(event('ls'), deps({ body: BAD, head: HEAD })).code).toBe(0);
    expect(afterDescription(event('git push origin other'), deps({ body: BAD, head: HEAD })).code).toBe(0);
    expect(afterDescription(event('git push --dry-run'), deps({ body: BAD, head: HEAD })).code).toBe(0);
    expect(afterDescription(event('gh api repos/o/r/pulls -f head=other'), deps({ body: BAD, head: HEAD })).code).toBe(
      0,
    );
    expect(afterDescription(event('git push', 'Edit'), deps({ body: BAD, head: HEAD })).code).toBe(0);
    expect(afterDescription(event('gh api -X PATCH repos/o/r/pulls/7 --input b.json'), good).message).toBe('');
    // a head GitHub hasn't caught up to is not judged
    expect(afterDescription(event('git push'), deps({ body: BAD, head: OLD })).code).toBe(0);
    expect(afterDescription('not json', good).code).toBe(0);
  });

  it('leaves a detached HEAD, a dependabot PR, a bot branch and any error alone', () => {
    const base = deps({ body: BAD, head: HEAD });
    const on = (branch: string): Deps => ({
      ...base,
      sh: (command, args) => (args.join(' ') === 'rev-parse --abbrev-ref HEAD' ? branch : base.sh(command, args)),
    });
    expect(afterDescription(event('git push'), on('HEAD')).code).toBe(0);
    expect(afterDescription(event('git push'), on('bot/sync-files')).code).toBe(0);
    const dependabot: Deps = {
      ...base,
      api: (method, route) => {
        const out = base.api(method, route);
        return Array.isArray(out) ? [{ ...out[0], user: { login: 'dependabot[bot]' } }] : out;
      },
    };
    expect(afterDescription(event('git push'), dependabot).code).toBe(0);
    const broken: Deps = {
      ...base,
      api: () => {
        throw new Error('HTTP 500');
      },
    };
    expect(afterDescription(event('git push'), broken).code).toBe(0);
  });
});

describe('the Slow tests approved box', () => {
  const box = (mark: string, ...tests: string[]) =>
    [
      `- [${mark}] **You:** Slow tests approved`,
      '',
      '  <details>',
      ...tests.map((t) => `  - ${t}`),
      '  </details>',
    ].join('\n');
  const body = (...boxes: string[]) => [GOOD, ...boxes].join('\n');
  const edited = (sent: string, live: string) =>
    verdict(`gh api -X PATCH repos/o/r/pulls/7 -f body='${sent}'`, deps({ body: live, head: HEAD }));
  const screens = (mark: string) => `- [${mark}] **You:** Screens approved`;

  it('keeps the owner’s tick over the same list', () => {
    expect(edited(body(box('x', 'a')), body(box('x', 'a'))) ?? '').not.toContain("owner's box ticked");
  });

  it('refuses a tick carried to another list', () => {
    expect(edited(body(box('x', 'a', 'b')), body(box('x', 'a')))).toContain('Slow tests approved');
  });

  it('refuses one box’s tick moved to another', () => {
    expect(edited(body(screens(' '), box('x', 'a')), body(screens('x'), box(' ', 'a')))).toContain("owner's box");
  });
});
