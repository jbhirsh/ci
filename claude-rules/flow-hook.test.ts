import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  bashVerdict,
  lastAssistantText,
  MAX_TRIES,
  realDeps,
  realStop,
  run,
  stopVerdict,
  type Deps,
  type StopDeps,
} from './flow-hook.ts';
import { approve } from './flow.ts';

const goodIssue = '## Goal\n\nx\n\n## Acceptance criteria\n\n- [ ] a\n';
const goodPlan = [
  '# Plan (current)',
  '**Status:** approved',
  ...['In short', 'How it works', 'Decided', 'What could break', 'Rollout'].map((h) => `## ${h}`),
  '## Revisions (newest first)',
  '| What changed | Why | Who |',
  '|---|---|---|',
  '| **Review** | review: no findings | Review agent |',
].join('\n');

const files: Record<string, string> = {
  'good.md': goodIssue,
  'bad.md': '## Plan\n\nx',
  'free.md': 'note <!-- no-template: a one-off record -->',
  'plan.md': goodPlan,
  'bad-plan.md': 'hello',
  'note.md': 'hello',
  'pr.md': 'Closes #7',
  'pr12.md': 'Fixes #12',
  'part.md': 'Part of #7',
};
const seen: unknown[] = [];
const deps = (over: Partial<Deps> = {}): Deps => ({
  read: (f) => files[f] ?? null,
  issue: (repo, n) => (seen.push([repo, n]), goodIssue),
  comments: () => [],
  live: () => '',
  ...over,
});
const post = (route: string, file: string, extra = '') => `gh api ${extra} repos/o/r/${route} -F body=@${file}`;
const verdict = (c: string, d = deps()) => bashVerdict(c, d);

describe('auto-merge', () => {
  it.each([
    'gh api -X PUT repos/o/r/pulls/5/ccr/auto_merge -f merge_method=squash',
    'gh pr merge 5 --auto --squash',
    'gh api graphql -f query=mutation{enablePullRequestAutoMerge(input:{})}',
  ])('refuses %s', (c) => {
    expect(verdict(c)).toMatch(/^Step 13 · Ready: a thread never turns on auto-merge/);
  });
  it.each([
    'gh pr view 5',
    'gh pr merge 5 --squash',
    'gh pr view 5 --auto',
    'gh issue merge 5 --auto',
    'git pr merge 5 --auto',
    'gh api repos/o/r/pulls/5',
    'grep -n enablePullRequestAutoMerge sync/sync.ts',
    'git commit -m "mention /ccr/auto_merge"',
    'gh issue view 5 enablePullRequestAutoMerge',
  ])('allows %s', (c) => {
    expect(verdict(c)).toBeNull();
  });
});

describe('a new issue', () => {
  it('passes a good body and one that opts out, and refuses a bad one', () => {
    expect(verdict(post('issues', 'good.md'))).toBeNull();
    expect(verdict(post('issues', 'free.md'))).toBeNull();
    expect(verdict(post('issues', 'bad.md'))).toMatch(
      /^This new issue is not ready, so it is held:\n {2}- Step 1 · Ticket: .*\nFix it in a command of its own first, then send it again\.$/s,
    );
  });
  it('lets through a body it cannot read, a non-POST, and routes it does not check', () => {
    expect(verdict('gh api repos/o/r/issues -f body="$X"')).toBeNull();
    expect(verdict('gh api -X PATCH repos/o/r/issues -F body=@bad.md')).toBeNull();
    expect(verdict('gh api repos/o/r -F body=@bad.md')).toBeNull();
    expect(verdict('gh api orgs/o/r/issues -F body=@bad.md')).toBeNull();
    expect(verdict(post('issues/5/labels', 'bad.md'))).toBeNull();
    expect(verdict(post('issues/5/x/comments', 'bad-plan.md'))).toBeNull();
    expect(verdict('echo hi')).toBeNull();
    expect(verdict(post('releases', 'pr.md'))).toBeNull();
  });
});

describe('a new Plan comment', () => {
  it('passes a good plan and refuses a broken one', () => {
    expect(verdict(post('issues/5/comments', 'plan.md'))).toBeNull();
    files['plan2.md'] = goodPlan.replace('## Decided\n', '');
    expect(verdict(post('issues/5/comments', 'plan2.md'))).toMatch(
      /^This Plan comment is not ready, so it is held:\n {2}- Step 7 · Plan comment: add the "## Decided" section\./,
    );
  });
  it('leaves other comments, edits and other routes alone', () => {
    expect(verdict(post('issues/5/comments', 'note.md'))).toBeNull();
    expect(verdict(post('issues/5/comments', 'bad-plan.md'))).toBeNull();
    expect(verdict(post('issues/comments/9', 'bad-plan.md'))).toBeNull();
    expect(verdict(post('pulls/5/comments', 'bad-plan.md'))).toBeNull();
  });
  it('checks only a comment, never another route, however the body starts', () => {
    files['planish.md'] = '# Plan (current)\nbroken';
    expect(verdict(post('issues/5/comments', 'planish.md'))).not.toBeNull();
    for (const route of ['issues/5/labels', 'issues/5', 'issues/5/comments/9', 'pulls/5/comments']) {
      expect(verdict(post(route, 'planish.md'))).toBeNull();
    }
  });
});

const LONG = `${Array.from({ length: 21 }, () => 'word').join(' ')}.`;
const LONG_AGAIN = `${Array.from({ length: 22 }, () => 'word').join(' ')}.`;

describe('the writing of an issue or a Plan comment', () => {
  files['long.md'] = `${goodIssue}\n${LONG}`;
  files['long-free.md'] = `<!-- no-template: a record -->\n${LONG}`;
  files['long-plan.md'] = `${goodPlan}\n\n${LONG}`;
  const edit = (route: string, file: string) => `gh api -X PATCH repos/o/r/${route} -F body=@${file}`;

  it('holds a new one with a long sentence, its shape opted out or not', () => {
    expect(verdict(post('issues', 'long.md'))).toMatch(/not ready.*Writing: "word .*21 words, over 20/s);
    expect(verdict(post('issues', 'long-free.md'))).toContain('21 words, over 20');
    expect(verdict(post('issues/5/comments', 'long-plan.md'))).toContain('21 words, over 20');
  });

  it('holds an edit for what it adds, not for what was there', () => {
    const asked: string[] = [];
    const now = (text: string | null) => deps({ live: (route) => (asked.push(route), text) });
    const held = /^This edit adds text that is hard to read, so it is held:\n {2}- Writing: .*21 words, over 20/;
    expect(verdict(edit('issues/5', 'long.md'), now(goodIssue))).toMatch(held);
    expect(verdict(edit('issues/comments/9', 'long-plan.md'), now(goodPlan))).toMatch(held);
    expect(asked).toEqual(['repos/o/r/issues/5', 'repos/o/r/issues/comments/9']);
    expect(verdict(edit('issues/5', 'long.md'), now(`Old text.\n\n${LONG}`))).toBeNull();
    expect(verdict(edit('issues/5', 'long.md'), now(LONG_AGAIN))).toMatch(held);
    expect(verdict(edit('issues/5', 'good.md'), now(''))).toBeNull();
  });

  it('judges a file as the same command writes it', () => {
    const write = (text: string) => `cat > long.md <<'EOF'\n${text}\nEOF\n${edit('issues/5', 'long.md')}`;
    expect(verdict(write('Short now.'), deps({ live: () => '' }))).toBeNull();
    expect(verdict(write(LONG_AGAIN), deps({ live: () => LONG }))).toContain('22 words');
  });

  it("lets through a PR's description, another comment, another route and what it cannot read", () => {
    expect(verdict(edit('issues/5', 'long.md'), deps({ live: () => null }))).toBeNull();
    for (const route of ['issues/comments/9', 'pulls/5', 'issues/5/labels', 'issues/x']) {
      expect(verdict(edit(route, 'long.md'))).toBeNull();
    }
    expect(verdict('gh api -X PATCH repos/o/r/issues/5 -f body="$X"')).toBeNull();
    expect(verdict('gh api -X PATCH x/repos/o/r/issues/5 -F body=@long.md')).toBeNull();
    expect(verdict('gh api -X PUT repos/o/r/issues/5 -F body=@long.md')).toBeNull();
  });

  it('holds an edit in a repo and an issue of any name and number', () => {
    expect(verdict('gh api -X PATCH repos/jbhirsh/fog-and-frontier/issues/478 -F body=@long.md')).toContain('21 words');
  });

  it('goes on to the commands after an edit', () => {
    expect(verdict(`${edit('issues/5', 'good.md')} && ${post('issues', 'bad.md')}`)).toMatch(/^This new issue/);
  });
});

describe('a PR that closes an issue', () => {
  const pr = (file: string, title = "'Add x'") => `gh api repos/o/r/pulls -f title=${title} -F body=@${file}`;
  it('refuses a Goal issue with no Plan comment, naming the issue', () => {
    seen.length = 0;
    expect(verdict(pr('pr12.md'))).toMatch(/^This PR closes Goal issue #12, which has no Plan comment/);
    expect(seen).toEqual([['o/r', 12]]);
    expect(verdict(pr('pr.md'))).toContain('Step 7 · Plan comment: post the approved plan');
  });
  it('passes with a Plan comment, a Problem or Goal-less issue, Part of, a fix or chore title', () => {
    expect(verdict(pr('pr.md'), deps({ comments: () => ['x', goodPlan] }))).toBeNull();
    expect(verdict(pr('pr.md'), deps({ issue: () => '## Problem\n' }))).toBeNull();
    expect(verdict(pr('pr.md'), deps({ issue: () => '## Goals\n' }))).toBeNull();
    expect(verdict(pr('part.md'))).toBeNull();
    expect(verdict(pr('pr.md'), deps({ issue: () => '## Goal  \nx' }))).toMatch(/no Plan comment/);
    expect(verdict(pr('pr.md', 'Fix-x'))).toBeNull();
    expect(verdict(pr('pr.md', 'chore:x'))).toBeNull();
  });
  it('matches the title from its start and by whole word', () => {
    expect(verdict(pr('pr.md', 'Prefix-x'))).not.toBeNull();
    expect(verdict(pr('pr.md', 'Fixture'))).not.toBeNull();
  });
  it('needs no title, and lets through an issue or comments it cannot read', () => {
    expect(verdict('gh api repos/o/r/pulls -F body=@pr.md')).toMatch(/no Plan comment/);
    expect(verdict(pr('pr.md'), deps({ issue: () => null }))).toBeNull();
    expect(verdict(pr('pr.md'), deps({ comments: () => null }))).toBeNull();
    expect(verdict('gh api repos/o/r/pulls/5/x -F body=@pr.md')).toBeNull();
  });
});

describe('the Stop hook', () => {
  const calls: unknown[] = [];
  const stop = (over: Partial<StopDeps> = {}, tries = { n: 0 }): StopDeps => ({
    active: () => ({ repo: 'o/r', issue: '7' }),
    approved: () => true,
    hasPr: () => false,
    lastMessage: () => 'working on it.',
    tries: (s) => (calls.push(['tries', s]), tries.n),
    setTries: (s, n) => (calls.push(['set', s, n]), (tries.n = n)),
    ...over,
  });
  const input = JSON.stringify({ session_id: 's', transcript_path: '/t' });

  it('asks for the next step first, then for spaced retries, then stops after the cap', () => {
    const t = { n: 0 };
    expect(stopVerdict(input, stop({}, t))).toBe(
      'The plan for o/r#7 is approved and no PR is open: carry on with step 8 · Implement. If you must stop, tell the owner what you are waiting on, and message the coordinator.',
    );
    expect(stopVerdict(input, stop({}, t))).toBe(
      'Still no PR for o/r#7 (try 2 of 6). Carry on, or set a wake-up in 5 minutes with send_later and message the coordinator that you are stuck.',
    );
    expect(t.n).toBe(2);
    t.n = MAX_TRIES - 1;
    expect(stopVerdict(input, stop({}, t))).toContain('(try 6 of 6)');
    expect(stopVerdict(input, stop({}, t))).toBeNull();
  });
  it('spaces the retries 5, 10, 30, 60 minutes, then 2 hours', () => {
    const t = { n: 1 };
    const waits = [1, 2, 3, 4, 5].map(() => /wake-up in (.*?) with/.exec(stopVerdict(input, stop({}, t))!)![1]);
    expect(waits).toEqual(['5 minutes', '10 minutes', '30 minutes', '60 minutes', '2 hours']);
  });
  it('counts per session, and by "unknown" with none', () => {
    calls.length = 0;
    stopVerdict('{}', stop());
    expect(calls).toEqual([
      ['tries', 'unknown'],
      ['set', 'unknown', 1],
    ]);
  });
  it('lets a continued turn stop, and an inactive hook flag block as usual', () => {
    expect(stopVerdict('{"session_id":"s","stop_hook_active":true}', stop())).toBeNull();
    expect(stopVerdict('{"session_id":"s","stop_hook_active":false}', stop())).not.toBeNull();
  });
  it('takes a question closed by a bracket, quote, emphasis or space for a question', () => {
    for (const end of ['?)', '?"', "?'", '?**', '?_', '?\n\n']) {
      expect(stopVerdict(input, stop({ lastMessage: () => `Which one${end}` }))).toBeNull();
    }
    expect(stopVerdict(input, stop({ lastMessage: () => 'Which one?!' }))).not.toBeNull();
  });
  it('lets a thread stop with no flow, no approval, an open or unknown PR, or a question asked', () => {
    expect(stopVerdict(input, stop({ active: () => null }))).toBeNull();
    expect(stopVerdict(input, stop({ approved: () => false }))).toBeNull();
    expect(stopVerdict(input, stop({ hasPr: () => true }))).toBeNull();
    expect(stopVerdict(input, stop({ hasPr: () => null }))).toBeNull();
    expect(stopVerdict(input, stop({ lastMessage: () => 'Which one?\n' }))).toBeNull();
  });
  it('does not take a question mid-message, or a missing transcript or message, for a question', () => {
    expect(stopVerdict(input, stop({ lastMessage: () => 'Which? Working.' }))).not.toBeNull();
    expect(stopVerdict(input, stop({ lastMessage: () => '' }))).not.toBeNull();
    const asked: string[] = [];
    expect(stopVerdict('{"session_id":"s"}', stop({ lastMessage: (t) => (asked.push(t), 'x?') }))).not.toBeNull();
    expect(asked).toEqual([]);
  });
});

describe('lastAssistantText', () => {
  const line = (o: unknown) => JSON.stringify(o);
  it('reads the last assistant message, text blocks only, or a plain string', () => {
    const t = [
      line({ type: 'assistant', message: { content: [{ type: 'text', text: 'old' }] } }),
      line({
        type: 'assistant',
        message: {
          content: [{ type: 'text', text: 'a' }, { type: 'tool_use' }, { type: 'text', text: 'b' }],
        },
      }),
      line({ type: 'user', message: { content: 'hi' } }),
    ].join('\n');
    expect(lastAssistantText(t)).toBe('a\nb');
    expect(lastAssistantText(line({ type: 'assistant', message: { content: 'plain' } }))).toBe('plain');
    expect(lastAssistantText(line({ type: 'assistant', message: {} }))).toBe('');
    expect(lastAssistantText(line({ type: 'assistant' }))).toBe('');
    expect(lastAssistantText(line({ type: 'user' }) + '\n')).toBe('');
  });
});

describe('run', () => {
  const bash = (command: unknown, name = 'Bash') => JSON.stringify({ tool_name: name, tool_input: { command } });
  it('refuses with exit 2 and the message, and allows with exit 0', () => {
    expect(run(bash('gh pr merge 1 --auto'), false, deps())).toEqual({
      code: 2,
      message: expect.stringContaining('Step 13'),
    });
    expect(run(bash('ls'), false, deps())).toEqual({ code: 0, message: '' });
  });
  it('looks only at Bash commands that are text', () => {
    expect(run(bash('gh pr merge 1 --auto', 'Read'), false, deps()).code).toBe(0);
    expect(run(bash(5), false, deps()).code).toBe(0);
    expect(run('{}', false, deps()).code).toBe(0);
    expect(run('{"tool_name":"Bash"}', false, deps()).code).toBe(0);
  });
  it('sends a Stop event to the Stop hook and a Bash event to the Bash hook, never both', () => {
    const refusing = {
      ...({} as StopDeps),
      active: () => ({ repo: 'o/r', issue: '1' }),
      approved: () => true,
      hasPr: () => false,
      lastMessage: () => '',
      tries: () => 0,
      setTries: () => {},
    };
    expect(run('{}', true, deps(), refusing)).toEqual({
      code: 2,
      message: expect.stringContaining('o/r#1'),
    });
    expect(run(bash('gh pr merge 1 --auto'), true, deps(), refusing).message).toContain('o/r#1');
    expect(run(bash('ls'), false, deps(), refusing)).toEqual({ code: 0, message: '' });
  });
  it('runs the Stop hook with --stop, and never blocks on an error of its own', () => {
    const d = { ...({} as StopDeps), active: () => null };
    expect(run('{}', true, deps(), d)).toEqual({ code: 0, message: '' });
    expect(run('not json', false, deps())).toEqual({ code: 0, message: '' });
    expect(run('not json', true, deps(), d)).toEqual({ code: 0, message: '' });
  });
});

describe('the real dependencies', () => {
  const dir = mkdtempSync(join(tmpdir(), 'flowhook-'));
  const bin = join(dir, 'bin');
  const old = { path: process.env.PATH, flow: process.env.FLOW_DIR };
  const fakeGh = (answer: unknown) => {
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(dir, 'answer.json'), JSON.stringify(answer));
    writeFileSync(join(bin, 'gh'), `#!/bin/sh\necho "$@" >> "${dir}/calls"\ncat "${dir}/answer.json"\n`);
    chmodSync(join(bin, 'gh'), 0o755);
  };
  beforeEach(() => {
    process.env.PATH = `${bin}:${old.path}`;
    process.env.FLOW_DIR = join(dir, 'flow');
  });
  afterEach(() => {
    process.env.PATH = old.path;
    process.env.FLOW_DIR = old.flow;
  });

  it('reads files, and an issue and its comments through gh', () => {
    writeFileSync(join(dir, 'f.md'), 'text');
    expect(realDeps.read(join(dir, 'f.md'))).toBe('text');
    expect(realDeps.read(join(dir, 'missing'))).toBeNull();
    fakeGh({ body: 'b' });
    expect(realDeps.issue('o/r', 3)).toBe('b');
    fakeGh({ body: null });
    expect(realDeps.issue('o/r', 3)).toBe('');
    expect(realDeps.live('repos/o/r/issues/3')).toBe('');
    fakeGh({ body: 'live' });
    expect(realDeps.live('repos/o/r/issues/comments/3')).toBe('live');
    fakeGh({ body: 'b', pull_request: {} });
    expect(realDeps.live('repos/o/r/issues/3')).toBeNull();
    fakeGh([{ body: 'c1' }, { body: 'c2' }]);
    expect(realDeps.comments('o/r', 3)).toEqual(['c1', 'c2']);
    fakeGh('not an object');
    expect(realDeps.comments('o/r', 3)).toBeNull();
    writeFileSync(join(bin, 'gh'), '#!/bin/sh\nexit 1\n');
    expect(realDeps.issue('o/r', 3)).toBeNull();
    expect(realDeps.comments('o/r', 3)).toBeNull();
    expect(realDeps.live('repos/o/r/issues/3')).toBeNull();
    expect(realStop.hasPr('o/r', '7')).toBeNull();
  });

  it('knows its flow, approval, open PR and tries from disk and gh', () => {
    expect(realStop.active()).toBeNull();
    mkdirSync(join(dir, 'flow'), { recursive: true });
    writeFileSync(join(dir, 'flow', 'active.json'), '{"repo":"o/r","issue":"7"}');
    expect(realStop.active()).toEqual({ repo: 'o/r', issue: '7' });
    expect(realStop.approved('o/r', '7')).toBe(false);
    approve('o/r', '7', 'cmsg', join(dir, 'flow'));
    expect(realStop.approved('o/r', '7')).toBe(true);
    fakeGh([{ body: 'Part of #7' }, { body: null }]);
    expect(realStop.hasPr('o/r', '7')).toBe(true);
    fakeGh([{ body: 'Part of jbhirsh/ci#7' }]);
    expect(realStop.hasPr('o/r', '7')).toBe(true);
    expect(realStop.hasPr('o/r', '70')).toBe(false);
    fakeGh([{ body: 'Part of #7' }, { body: null }]);
    expect(realStop.hasPr('o/r', '8')).toBe(false);
    expect(realStop.tries('sess')).toBe(0);
    realStop.setTries('sess', 3);
    expect(realStop.tries('sess')).toBe(3);
  });

  it('reads the last message from a transcript file', () => {
    const t = join(dir, 't.jsonl');
    writeFileSync(t, JSON.stringify({ type: 'assistant', message: { content: 'Done?' } }));
    expect(realStop.lastMessage(t)).toBe('Done?');
  });
});
