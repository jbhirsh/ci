import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { fakeFetch } from '../../review/fakeFetch.ts';
import {
  BODY_MAX,
  api,
  checkIssue,
  excerpt,
  findOpen,
  fit,
  fold,
  lastOf,
  main,
  PATCH_MAX,
  plan,
  recheckFor,
  refusedText,
  REPORT_MAX,
  TEXT_MAX,
  titled,
  writeOutputs,
} from './publish.ts';
import { sha256 } from './recheck.ts';

const API = 'https://api.github.com';
const PATCH =
  'diff --git a/api/_instagram.ts b/api/_instagram.ts\n--- a/api/_instagram.ts\n+++ b/api/_instagram.ts\n@@ -1 +1 @@\n-a\n+b\n';

describe('titled', () => {
  it('takes a leading # line as the title', () => {
    expect(titled('\n# Fix it\n\nBody\n', 'fallback')).toEqual({ title: 'Fix it', body: 'Body' });
    expect(titled('No title\n', 'fallback')).toEqual({ title: 'fallback', body: 'No title' });
  });
  it('skips every blank line before it, and reads a CRLF file', () => {
    expect(titled('\n\n  # T\nB', 'f')).toEqual({ title: 'T', body: 'B' });
    expect(titled('# T\r\nB', 'f')).toEqual({ title: 'T', body: 'B' });
  });
  it('takes only a line that starts with "# "', () => {
    expect(titled('x # T', 'f').title).toBe('f');
    expect(titled('#T', 'f').title).toBe('f');
    expect(titled('#   Two words  ', 'f').title).toBe('Two words');
  });
  it('cuts a long title after trimming it, and trims the cut', () => {
    const long = 'x'.repeat(80);
    expect(titled(`#     ${long}`, 'f').title).toBe('x'.repeat(72));
    expect(titled(`# ${'a'.repeat(71)} ${long}`, 'f').title).toBe('a'.repeat(71));
  });
});

describe('fold', () => {
  it('trims what it folds', () => {
    expect(fold('S', '\nx\n')).toBe('<details><summary>S</summary>\n\nx\n\n</details>');
  });
});

describe('recheckFor', () => {
  const result = (patch: string) =>
    JSON.stringify({ status: 'passed', exit: 0, sha: sha256(patch), output: '' });
  it('trusts a result only for this very patch', () => {
    expect(recheckFor(result(PATCH), PATCH)).toMatchObject({ status: 'passed' });
    expect(recheckFor(result(PATCH), null)).toBeNull();
    expect(recheckFor(result('other'), PATCH)).toBeNull();
    expect(recheckFor(undefined, PATCH)).toBeNull();
  });
});

describe('writeOutputs', () => {
  it("sets each output, and logs the item's url when there is one", () => {
    const set: string[][] = [];
    const log: string[] = [];
    writeOutputs(
      { url: 'https://p/9', kind: 'pr' },
      (k, v) => set.push([k, v]),
      (l) => log.push(l),
    );
    expect(set).toEqual([
      ['url', 'https://p/9'],
      ['kind', 'pr'],
    ]);
    expect(log).toEqual(['Published: https://p/9']);
    writeOutputs(
      { url: '', kind: 'comment' },
      () => {},
      (l) => log.push(l),
    );
    expect(log).toHaveLength(1);
  });
  it('writes the summary to the job summary, never as an output', () => {
    const set: string[][] = [];
    const notes: string[] = [];
    writeOutputs(
      { url: '', kind: 'comment', summary: '## S\n' },
      (k, v) => set.push([k, v]),
      () => {},
      (m) => notes.push(m),
    );
    expect(notes).toEqual(['## S\n']);
    expect(set).toEqual([
      ['url', ''],
      ['kind', 'comment'],
    ]);
  });
});

describe('excerpt', () => {
  it('keeps a text that fits', () => {
    expect(excerpt('a\nb', 3, 'w')).toBe('a\nb');
  });
  it('cuts at the last line end before the limit, and says how much and where it is whole', () => {
    expect(excerpt('ab\ncd\nef', 6, 'the artifact')).toBe(
      'ab\ncd\n… 3 more characters, cut here: the artifact.',
    );
  });
  it('cuts mid-line when there is no line end before the limit', () => {
    expect(excerpt('abcdef', 4, 'w')).toBe('abcd\n… 2 more characters, cut here: w.');
    expect(excerpt('\nabcdef', 4, 'w')).toBe('\nabc\n… 3 more characters, cut here: w.');
  });
  it('closes a code fence the cut left open, and no other', () => {
    expect(excerpt('```text\nlog\nmore\n```', 12, 'w')).toBe(
      '```text\nlog\n```\n… 9 more characters, cut here: w.',
    );
    expect(excerpt('  ```\na\n```\nb\nc', 13, 'w')).toBe(
      '  ```\na\n```\nb\n… 2 more characters, cut here: w.',
    );
  });
  it('never splits a surrogate pair, at either end of the high range', () => {
    expect(excerpt('ab\u{10000}cd', 3, 'w')).toBe('ab\n… 4 more characters, cut here: w.');
    expect(excerpt('ab\u{10FFFF}cd', 3, 'w')).toBe('ab\n… 4 more characters, cut here: w.');
    expect(excerpt('ab\u{D7FF}cd', 3, 'w')).toBe('ab\u{D7FF}\n… 2 more characters, cut here: w.');
    expect(excerpt('ab\u{E000}cd', 3, 'w')).toBe('ab\u{E000}\n… 2 more characters, cut here: w.');
    expect(excerpt('ab😀cd', 3, 'w')).toBe('ab\n… 4 more characters, cut here: w.');
    expect(excerpt('abc😀d', 4, 'w')).toBe('abc\n… 3 more characters, cut here: w.');
  });
});

describe('lastOf', () => {
  it('keeps a log that fits', () => {
    expect(lastOf('a\nb', 3)).toBe('a\nb');
  });
  it('keeps the end, from a line start, saying what was cut', () => {
    expect(lastOf('one\ntwo\nthree', 8)).toBe(
      "… 8 earlier characters cut: the run's `autofix-*` artifact has it all.\nthree",
    );
  });
  it('drops the line end the window starts on', () => {
    expect(lastOf('ab\ncd', 3)).toBe(
      "… 3 earlier characters cut: the run's `autofix-*` artifact has it all.\ncd",
    );
  });
  it('cuts mid-line when the end is one long line', () => {
    expect(lastOf('abcdef', 2)).toBe(
      "… 4 earlier characters cut: the run's `autofix-*` artifact has it all.\nef",
    );
  });
});

describe('fit', () => {
  it('keeps a body GitHub takes', () => {
    const body = 'x'.repeat(BODY_MAX);
    expect(fit(body)).toBe(body);
  });
  it('cuts the middle of a longer one, keeping its start and its end', () => {
    const body = fit('s' + 'x'.repeat(BODY_MAX * 2) + '[The run](https://run).');
    expect(body.length).toBeLessThanOrEqual(BODY_MAX);
    expect(body.startsWith('sx')).toBe(true);
    expect(body.endsWith('x[The run](https://run).')).toBe(true);
    expect(body).toContain(
      `_… ${BODY_MAX * 2 + 24 - (BODY_MAX - 2_200) - 2_000} characters cut here, as GitHub refuses a longer body`,
    );
  });
  it('never leaves half a surrogate pair at the cut', () => {
    const start = 'x'.repeat(BODY_MAX - 2_000 - 201) + '😀';
    const body = fit(start + 'y'.repeat(BODY_MAX));
    expect(body.startsWith('x'.repeat(BODY_MAX - 2_000 - 201) + '\n')).toBe(true);
  });
});

describe('plan', () => {
  const base = {
    name: 'instagram',
    open: '',
    report: 'R',
    patch: null,
    pr: null,
    findings: null,
    rules: { allowed: ['api/_instagram*.ts'], refused: [], refusedLines: [] },
    runUrl: 'https://run',
  };
  const only = (input: Parameters<typeof plan>[0]) => {
    const actions = plan(input);
    expect(actions).toHaveLength(1);
    return actions[0] as { kind: string; body: string; title?: string; number?: number };
  };
  it('cuts every quoted part of a failed recheck, so the body fits whole with its run link', () => {
    const rules = { ...base.rules };
    const p = only({
      ...base,
      rules,
      patch: PATCH + '+// x\n'.repeat(20_000),
      pr: '# T\n\n' + 'd\n'.repeat(20_000),
      report: 'r\n'.repeat(20_000),
      recheckRequired: true,
      recheck: { status: 'failed', sha: 's', output: 'o\n'.repeat(20_000) },
    });
    expect(p.kind).toBe('issue');
    expect(p.body.length).toBeLessThanOrEqual(BODY_MAX);
    expect(p.body).not.toContain('characters cut here, as GitHub refuses');
    expect(p.body).toContain('[The run](https://run).');
    expect(p.body).toContain("cut here: the run's `autofix-*` artifact has it all.");
    expect(p.body).toContain("cut here: the check's report artifact has it all.");
    expect(p.body).toContain("earlier characters cut: the run's `autofix-*` artifact has it all.");
  });
  describe('for the audit, whose issue the PR follows (ci#360)', () => {
    const pr =
      "# Fix\n\n## Goal\n\n- Clear it.\n- No issue: this is the weekly audit's own fix.\n\n## Changes\n\nx";
    const audit = (over: Partial<Parameters<typeof plan>[0]>) =>
      plan({
        ...base,
        patch: PATCH,
        pr,
        issue: '476',
        recheckRequired: true,
        recheck: { status: 'passed', sha: 's', remaining: 0, output: 'ok' },
        ...over,
      })[0].body;
    it('closes the issue when the recheck left nothing and Claude left no findings', () => {
      expect(audit({})).toContain('- Closes #476.');
      expect(audit({})).not.toContain('No issue');
    });
    it.each([
      ['findings remain', { recheck: { status: 'passed' as const, remaining: 2, output: '' } }],
      ['the recheck gave no count', { recheck: { status: 'passed' as const, output: '' } }],
    ])('is only part of it when %s', (_why, over) => {
      expect(audit(over)).toContain('- Part of #476.');
    });
    it('is only part of it when Claude also left findings', () => {
      expect(audit({ findings: '# Left\n\nthese' })).toContain('- Part of #476.');
    });
    it('leaves a PR with no tracking issue as it is today', () => {
      const body = audit({ issue: undefined });
      expect(body).toContain("- No issue: this is the weekly audit's own fix.");
      expect(body).not.toMatch(/Closes|Part of/);
    });
  });
  it('quotes the recheck output trimmed', () => {
    const p = only({
      ...base,
      patch: PATCH,
      pr: '# T',
      recheckRequired: true,
      recheck: { status: 'failed', sha: 's', output: '  o  ' },
    });
    expect(p.body).toContain('```text\no\n```');
  });
  it('cuts findings and lists at most 50 refused files', () => {
    const f = only({ ...base, findings: '# F\n\n' + 'f\n'.repeat(20_000) });
    expect(f.body.length).toBeLessThan(TEXT_MAX + REPORT_MAX);
    const files = Array.from({ length: 60 }, (_, i) =>
      PATCH.replaceAll('api/_instagram.ts', `src/x${i}.ts`),
    ).join('');
    const r = only({ ...base, patch: files, pr: '# T' });
    expect(r.body).toContain('- … and 10 more');
    expect(r.body).toContain('- `src/x49.ts`');
    expect(r.body).not.toContain('- `src/x50.ts`');
    const fifty = Array.from({ length: 50 }, (_, i) =>
      PATCH.replaceAll('api/_instagram.ts', `src/y${i}.ts`),
    ).join('');
    expect(only({ ...base, patch: fifty, pr: '# T' }).body).not.toContain('more');
    expect(PATCH_MAX + REPORT_MAX + 3 * TEXT_MAX).toBeLessThan(BODY_MAX);
  });
  it("cuts every body, a PR's too", () => {
    const [pr] = plan({ ...base, patch: PATCH, pr: `# T\n\n${'b'.repeat(BODY_MAX + 10)}` });
    expect(pr?.body.length).toBeLessThanOrEqual(BODY_MAX);
    expect(pr?.body).toContain('characters cut here, as GitHub refuses a longer body');
  });
  it('opens an issue of findings alone on its own, not after a PR', () => {
    expect(only({ ...base, findings: '# F\n\nx' })).toMatchObject({
      kind: 'issue',
      afterPr: false,
    });
  });
  it('comments on an open item', () => {
    const p = only({ ...base, open: '12' });
    expect(p).toMatchObject({ kind: 'comment', number: 12 });
    expect(p.body).toContain('failed again. [The run](https://run)');
    expect(p.body).toContain('Generated by [Claude Code]');
  });
  it('makes a PR of an allowed patch', () => {
    expect(plan({ ...base, patch: PATCH, pr: '# Read the new embed page\n\nThe body' })).toEqual([
      { kind: 'pr', title: 'Read the new embed page', body: 'The body' },
    ]);
  });
  it('makes an issue of a patch outside the allowed files, or adding a refused line', () => {
    const rules = { ...base.rules, allowed: ['src/**'] };
    const p = only({ ...base, rules, patch: PATCH, pr: '# T\n\nB' });
    expect(p.kind).toBe('issue');
    expect(p.body).toContain('- `api/_instagram.ts`');
    expect(p.body).toContain('```diff');
    // The patch is quoted trimmed, its fence closing on its last line.
    expect(p.body).toContain(`${PATCH.trim()}\n\`\`\``);
    expect(PATCH.endsWith('\n')).toBe(true);
    const line = only({
      ...base,
      rules: { ...base.rules, refusedLines: ['nosemgrep'] },
      patch: `${PATCH}+// nosemgrep\n`,
      pr: '# T',
    });
    expect(line.body).toContain('a line holding `nosemgrep`');
  });
  it('holds a PR to a recheck that passed, and shows its output', () => {
    const fix = { ...base, patch: PATCH, pr: '# Fix\n\nB', recheckRequired: true };
    const failed = only({ ...fix, recheck: { status: 'failed', exit: 1, output: 'boom' } });
    expect(failed.kind).toBe('issue');
    expect(failed.body).toContain(
      "the recheck (the check run again on the fix, in a job without Claude) didn't pass",
    );
    expect(failed.body).toContain('The recheck (failed, exit 1)');
    expect(failed.body).toContain('boom');
    expect(only({ ...fix, recheck: null }).body).toContain('The recheck left no result.');
    const passed = only({ ...fix, recheck: { status: 'passed', exit: 0, output: '' } });
    expect(passed.kind).toBe('pr');
    expect(passed.body).toContain('The recheck (passed, exit 0)');
    expect(passed.body).toContain('(no output)');
  });
  it('makes a PR and an issue for what the fix left', () => {
    const actions = plan({
      ...base,
      patch: PATCH,
      pr: '# Fix',
      findings: '# Two have no successor\n\nX',
    });
    expect(actions.map((a) => a.kind)).toEqual(['pr', 'issue']);
    expect(actions[1]).toMatchObject({ title: 'Two have no successor', afterPr: true });
  });
  it('makes an issue of findings, or of nothing', () => {
    expect(only({ ...base, findings: '# Blocked\n\nWhy' })).toMatchObject({
      kind: 'issue',
      title: 'Blocked',
    });
    const none = only(base);
    expect(none).toMatchObject({ kind: 'issue', title: 'The instagram check is failing' });
    expect(none.body).toContain('left no fix and no findings');
    expect(only({ ...base, report: '' }).body).toContain('(no report)');
    const withWords = only({ ...base, pr: '# A fix', log: 'error_max_turns' });
    expect(withWords.body).toContain("Claude's description of a fix it didn't leave");
    expect(withWords.body).toContain('error_max_turns');
  });
  it('comments on a tracking issue, or keeps a fixed title', () => {
    const c = only({ ...base, findings: '# Blocked\n\nWhy', issue: '7' });
    expect(c).toMatchObject({ kind: 'comment', number: 7 });
    expect(c.body).toContain('## Blocked\n\nWhy');
    const titledIssue = only({
      ...base,
      findings: '# Blocked\n\nWhy',
      title: 'Mutation sweep failed',
    });
    expect(titledIssue).toMatchObject({ kind: 'issue', title: 'Mutation sweep failed' });
    expect(titledIssue.body).toContain('**Blocked**');
    expect(only({ ...base, title: 'The instagram check is failing' }).body).not.toContain('**');
  });
  it('shows a recheck with no exit code by its status alone', () => {
    const fix = { ...base, patch: PATCH, pr: '# Fix', recheckRequired: true };
    const body = only({ ...fix, recheck: { status: 'no-patch', output: 'x' } }).body;
    expect(body).toContain('The recheck (no-patch)</summary>');
  });
  it("quotes Claude's log trimmed", () => {
    expect(only({ ...base, log: '\nerr\n' }).body).toContain('```text\nerr\n```');
  });
  it("keeps the end of a long log of Claude's pass", () => {
    const log = `${'line\n'.repeat(TEXT_MAX)}error_max_turns`;
    const body = only({ ...base, log }).body;
    expect(body).toContain('earlier characters cut');
    expect(body).toContain('error_max_turns\n```');
    expect(body.length).toBeLessThan(TEXT_MAX + 2_000);
  });
  it('says when a refused patch came with no description', () => {
    expect(refusedText({ name: 'x', patch: PATCH, pr: null }, ['p'])).toContain('(none)');
  });
  it('says nothing of an empty pass when there are findings', () => {
    expect(only({ ...base, findings: '# Blocked\n\nWhy' }).body).not.toContain('left no fix');
  });
  it('keeps a title to a commit subject', () => {
    expect(titled(`# ${'x'.repeat(100)}`, 'f').title).toHaveLength(72);
  });
});

describe('main', () => {
  const env = (over: Record<string, string> = {}) => ({
    REPO: 'jbhirsh/app',
    LABEL: 'instagram-canary',
    GH_TOKEN: 'ghs',
    NAME: 'instagram',
    RUN_URL: 'https://run',
    RUN_ID: '77',
    BOT_TOKEN: 'pat',
    ...over,
  });
  const dir = (files: Record<string, string>) => {
    const d = mkdtempSync(path.join(tmpdir(), 'pub-'));
    for (const [n, t] of Object.entries(files)) writeFileSync(path.join(d, n), t);
    return d;
  };
  const LABELS = `${API}/repos/jbhirsh/app/issues?state=open&per_page=1&labels=instagram-canary`;

  it('finds an open item, or none', async () => {
    expect(
      await main('find', env(), {
        fetchImpl: fakeFetch({ [`GET ${LABELS}`]: [200, [{ number: 5 }]] }),
      }),
    ).toEqual({ open: '5' });
    expect(
      await main('find', env(), { fetchImpl: fakeFetch({ [`GET ${LABELS}`]: [200, []] }) }),
    ).toEqual({ open: '' });
  });

  it('comments on the open item', async () => {
    const calls: { url: string; body?: string }[] = [];
    const fetchImpl = fakeFetch(
      { [`POST ${API}/repos/jbhirsh/app/issues/5/comments`]: [201, {}] },
      calls,
    );
    const out = await main('publish', env({ OPEN: '5', DIR: dir({ 'report.md': 'R' }) }), {
      fetchImpl,
      root: '/x',
    });
    expect(out).toMatchObject({ url: '', kind: 'comment' });
    expect(out.summary).toBe(
      '## Autofix: instagram\n\n- Commented on [#5](https://github.com/jbhirsh/app/issues/5)\n',
    );
    expect(calls[0].body).toContain('R');
  });

  it('opens an issue from findings, making the label if needed', async () => {
    const calls: { url: string; body?: string }[] = [];
    const fetchImpl = fakeFetch(
      {
        [`GET ${LABELS}`]: [200, []],
        [`POST ${API}/repos/jbhirsh/app/labels`]: [422, {}],
        [`POST ${API}/repos/jbhirsh/app/issues`]: [201, { html_url: 'https://i/1' }],
      },
      calls,
    );
    const out = await main('publish', env({ DIR: dir({ 'findings.md': '# Down\n\nX' }) }), {
      fetchImpl,
      root: '/x',
    });
    expect(out).toMatchObject({ url: 'https://i/1', kind: 'issue' });
    expect(out.summary).toBe('## Autofix: instagram\n\n- Opened an issue: [Down](https://i/1)\n');
    const made = JSON.parse(calls[2].body ?? '{}');
    expect(made).toMatchObject({ title: 'Down', labels: ['instagram-canary'] });
    expect(made.body).toMatch(/^X\n/);
  });

  it('pushes an allowed patch and opens a draft PR with the bot token', async () => {
    const calls: { url: string; body?: string; headers?: Record<string, string> }[] = [];
    const fetchImpl = fakeFetch(
      {
        [`GET ${LABELS}`]: [200, []],
        [`POST ${API}/repos/jbhirsh/app/labels`]: [201, {}],
        [`POST ${API}/repos/jbhirsh/app/pulls`]: [201, { number: 9, html_url: 'https://p/9' }],
        [`POST ${API}/repos/jbhirsh/app/issues/9/labels`]: [200, []],
      },
      calls,
    );
    const ran: string[][] = [];
    const d = dir({ 'fix.patch': PATCH, 'pr.md': '# Fix it\n\nBody' });
    const out = await main('publish', env({ DIR: d, ALLOWED: 'api/_instagram*.ts' }), {
      fetchImpl,
      root: '/x',
      git: (...args) => {
        ran.push(args);
        return args[0] === 'diff' ? ':100644 100644 a b M\0api/_instagram.ts\0' : '';
      },
    });
    expect(out).toMatchObject({ url: 'https://p/9', kind: 'pr' });
    expect(out.summary).toBe(
      '## Autofix: instagram\n\n- Opened a draft PR: [Fix it](https://p/9)\n',
    );
    expect(ran[0]).toEqual(['switch', '-c', 'autofix/instagram-77']);
    expect(ran[1]).toEqual(['apply', '--index', '--', path.join(d, 'fix.patch')]);
    expect(ran[4].at(-1)).toBe('HEAD:refs/heads/autofix/instagram-77');
    const pr = calls.find((c) => c.url.endsWith('/pulls'));
    expect(pr?.headers?.authorization).toBe('Bearer pat');
    expect(JSON.parse(pr?.body ?? '{}')).toMatchObject({
      draft: true,
      title: 'Fix it',
      base: 'main',
    });
  });

  it('undoes a patch whose real files differ from its headers, and opens an issue', async () => {
    const calls: { url: string; body?: string }[] = [];
    const fetchImpl = fakeFetch(
      {
        [`GET ${LABELS}`]: [200, []],
        [`POST ${API}/repos/jbhirsh/app/labels`]: [201, {}],
        [`POST ${API}/repos/jbhirsh/app/issues`]: [201, { html_url: 'https://i/2' }],
      },
      calls,
    );
    const ran: string[][] = [];
    const d = dir({ 'fix.patch': PATCH, 'pr.md': '# Fix it\n\nBody' });
    const out = await main('publish', env({ DIR: d, ALLOWED: 'api/_instagram*.ts' }), {
      fetchImpl,
      root: '/x',
      git: (...args) => {
        ran.push(args);
        return args[0] === 'diff'
          ? ':100644 100644 a b M\0api/_instagram.ts\0:000000 120000 0 c A\0api/_instagram.link.ts\0:100644 100644 a b M\0.github/w.yml\0'
          : '';
      },
    });
    expect(out).toMatchObject({ url: 'https://i/2', kind: 'issue' });
    expect(ran.at(-1)).toEqual(['reset', '--hard', 'HEAD']);
    const body = String(JSON.parse(calls.at(-1)?.body ?? '{}').body);
    expect(body).toContain('- `api/_instagram.link.ts`\n- `.github/w.yml`');
  });

  it('refuses a patch that staged nothing', async () => {
    const fetchImpl = fakeFetch({
      [`GET ${LABELS}`]: [200, []],
      [`POST ${API}/repos/jbhirsh/app/labels`]: [201, {}],
      [`POST ${API}/repos/jbhirsh/app/issues`]: [201, { html_url: 'https://i/3' }],
    });
    const d = dir({ 'fix.patch': PATCH, 'pr.md': '# T' });
    const out = await main('publish', env({ DIR: d, ALLOWED: 'api/**' }), {
      fetchImpl,
      root: '/x',
      git: () => '',
    });
    expect(out.kind).toBe('issue');
  });

  it('comments on an item the fix job missed, rather than opening another', async () => {
    const fetchImpl = fakeFetch({
      [`GET ${LABELS}`]: [200, [{ number: 4 }]],
      [`POST ${API}/repos/jbhirsh/app/issues/4/comments`]: [201, {}],
    });
    expect(
      await main('publish', env({ DIR: dir({ 'findings.md': '# X' }) }), { fetchImpl, root: '/x' }),
    ).toMatchObject({ url: '', kind: 'comment' });
  });

  it('with a tracking issue, counts only an open PR and comments on the issue', async () => {
    const PRS = `${API}/repos/jbhirsh/app/issues?state=open&per_page=100&labels=instagram-canary`;
    expect(
      await main('find', env({ ISSUE: '3' }), {
        fetchImpl: fakeFetch({
          [`GET ${PRS}`]: [200, [{ number: 3 }, { number: 8, pull_request: {} }]],
        }),
      }),
    ).toEqual({ open: '8' });
    const calls: { url: string; body?: string }[] = [];
    const fetchImpl = fakeFetch(
      {
        [`GET ${PRS}`]: [200, [{ number: 3 }]],
        [`GET ${API}/repos/jbhirsh/app/issues/3`]: [
          200,
          { state: 'open', labels: [{ name: 'weekly-audit' }] },
        ],
        [`POST ${API}/repos/jbhirsh/app/issues/3/comments`]: [201, {}],
      },
      calls,
    );
    const out = await main(
      'publish',
      env({ ISSUE: '3', ISSUE_LABEL: 'weekly-audit', DIR: dir({ 'findings.md': '# Left\n\nY' }) }),
      { fetchImpl, root: '/x' },
    );
    expect(out).toMatchObject({ url: '', kind: 'comment' });
    expect(calls.at(-1)?.body).toContain('## Left');
  });

  it('opens an issue when the tracking issue is closed, unlabelled or not a number', async () => {
    const fetchImpl = fakeFetch({
      [`GET ${API}/repos/jbhirsh/app/issues/3`]: [200, { state: 'closed', labels: [] }],
    });
    expect(await checkIssue(fetchImpl, 't', 'jbhirsh/app', '3', 'weekly-audit')).toBe('');
    expect(await checkIssue(fetchImpl, 't', 'jbhirsh/app', '3; x', 'weekly-audit')).toBe('');
    const missing = fakeFetch({ [`GET ${API}/repos/jbhirsh/app/issues/4`]: [404, {}] });
    expect(await checkIssue(missing, 't', 'jbhirsh/app', '4', 'weekly-audit')).toBe('');
  });

  it('takes a tracking issue only by a plain number, and by its label among others', async () => {
    const open = (labels?: { name: string }[]) =>
      [200, { state: 'open', labels }] as [number, unknown];
    const fetchImpl = fakeFetch({
      [`GET ${API}/repos/jbhirsh/app/issues/03`]: open([{ name: 'a' }]),
      [`GET ${API}/repos/jbhirsh/app/issues/3a`]: open([{ name: 'a' }]),
      [`GET ${API}/repos/jbhirsh/app/issues/33`]: open([{ name: 'b' }, { name: 'a' }]),
      [`GET ${API}/repos/jbhirsh/app/issues/34`]: open([{ name: 'b' }]),
      [`GET ${API}/repos/jbhirsh/app/issues/35`]: open(),
    });
    const check = (n: string) => checkIssue(fetchImpl, 't', 'jbhirsh/app', n, 'a');
    expect(await check('03')).toBe('');
    expect(await check('3a')).toBe('');
    expect(await check('33')).toBe('33');
    expect(await check('34')).toBe('');
    expect(await check('35')).toBe('');
  });

  it('sends JSON only with a body, and accepts only the statuses it is told to', async () => {
    const calls: { url: string; headers?: Record<string, string> }[] = [];
    const fetchImpl = fakeFetch({ [`POST ${API}/x`]: [201, { ok: 1 }] }, calls);
    expect(await api(fetchImpl, 't', 'POST', '/x', { a: 1 })).toEqual({ ok: 1 });
    expect(calls[0].headers?.['content-type']).toBe('application/json');
    await expect(api(fetchImpl, 't', 'GET', '/y')).rejects.toThrow('GET /y: HTTP 404');
    expect(calls[1].headers?.['content-type']).toBeUndefined();
    expect(await api(fetchImpl, 't', 'GET', '/y', undefined, 404)).toBeNull();
    expect(
      await findOpen(
        fakeFetch({
          [`GET ${API}/repos/r/issues?state=open&per_page=1&labels=l`]: [200, [{ number: 2 }]],
        }),
        't',
        'r',
        'l',
        false,
      ),
    ).toBe('2');
  });

  it('holds a fix to the recheck when RECHECK_REQUIRED, and keeps a fixed TITLE', async () => {
    const calls: { url: string; body?: string }[] = [];
    const fetchImpl = fakeFetch(
      {
        [`GET ${LABELS}`]: [200, []],
        [`POST ${API}/repos/jbhirsh/app/labels`]: [201, {}],
        [`POST ${API}/repos/jbhirsh/app/issues`]: [201, { html_url: 'https://i/7' }],
      },
      calls,
    );
    const out = await main(
      'publish',
      env({
        DIR: dir({ 'fix.patch': PATCH, 'pr.md': '# Fix it' }),
        ALLOWED: 'api/**',
        RECHECK_REQUIRED: 'true',
        TITLE: 'Instagram canary failed',
      }),
      {
        fetchImpl,
        root: '/x',
        git: () => {
          throw new Error('no git for an unchecked fix');
        },
      },
    );
    expect(out).toMatchObject({ url: 'https://i/7', kind: 'issue' });
    expect(JSON.parse(calls.at(-1)?.body ?? '{}').title).toBe('Instagram canary failed');
  });

  it('comments the leftovers on a tracking issue, linking the PR it opened', async () => {
    const PRS = `${API}/repos/jbhirsh/app/issues?state=open&per_page=100&labels=instagram-canary`;
    const calls: { url: string; body?: string }[] = [];
    const fetchImpl = fakeFetch(
      {
        [`GET ${PRS}`]: [200, []],
        [`GET ${API}/repos/jbhirsh/app/issues/3`]: [
          200,
          { state: 'open', labels: [{ name: 'w' }] },
        ],
        [`POST ${API}/repos/jbhirsh/app/labels`]: [201, {}],
        [`POST ${API}/repos/jbhirsh/app/pulls`]: [201, { number: 9, html_url: 'https://p/9' }],
        [`POST ${API}/repos/jbhirsh/app/issues/9/labels`]: [200, []],
        [`POST ${API}/repos/jbhirsh/app/issues/3/comments`]: [201, {}],
      },
      calls,
    );
    const d = dir({ 'fix.patch': PATCH, 'pr.md': '# Fix it', 'findings.md': '# Rest\n\nZ' });
    const out = await main(
      'publish',
      env({ DIR: d, ALLOWED: 'api/**', ISSUE: '3', ISSUE_LABEL: 'w' }),
      {
        fetchImpl,
        root: '/x',
        git: (...args) => (args[0] === 'diff' ? ':100644 100644 a b M\0api/_instagram.ts\0' : ''),
      },
    );
    expect(out).toMatchObject({ url: 'https://p/9', kind: 'pr' });
    const body = (url: string) => JSON.parse(calls.find((c) => c.url === url)?.body ?? '{}');
    expect(body(`${API}/repos/jbhirsh/app/labels`)).toEqual({
      name: 'instagram-canary',
      color: 'd93f0b',
      description: 'Follows a failing instagram check',
    });
    expect(body(`${API}/repos/jbhirsh/app/issues/9/labels`)).toEqual({
      labels: ['instagram-canary'],
    });
    expect(body(`${API}/repos/jbhirsh/app/issues/3/comments`).body).toMatch(
      /^Claude's fix for the rest is in https:\/\/p\/9\.\n\n## Rest/,
    );
  });

  it('runs git in the app root when given none', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'pub-git-'));
    const origin = path.join(tmp, 'origin.git');
    const app = path.join(tmp, 'app');
    const git = (cwd: string, ...args: string[]) =>
      execFileSync('git', args, { cwd, encoding: 'utf8' });
    git(tmp, 'init', '-q', '--bare', origin);
    git(tmp, 'init', '-q', '-b', 'main', app);
    execFileSync('mkdir', ['-p', path.join(app, 'api')]);
    writeFileSync(path.join(app, 'api', '_instagram.ts'), 'a\n');
    git(app, 'add', 'api/_instagram.ts');
    git(app, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'a');
    git(app, 'remote', 'add', 'origin', origin);
    const fetchImpl = fakeFetch({
      [`GET ${LABELS}`]: [200, []],
      [`POST ${API}/repos/jbhirsh/app/labels`]: [201, {}],
      [`POST ${API}/repos/jbhirsh/app/pulls`]: [201, { number: 9, html_url: 'https://p/9' }],
      [`POST ${API}/repos/jbhirsh/app/issues/9/labels`]: [200, []],
    });
    const d = dir({ 'fix.patch': PATCH, 'pr.md': '# Fix it' });
    const out = await main('publish', env({ DIR: d, ALLOWED: 'api/**' }), {
      fetchImpl,
      root: app,
    });
    expect(out).toMatchObject({ url: 'https://p/9', kind: 'pr' });
    expect(git(origin, 'show', 'autofix/instagram-77:api/_instagram.ts')).toBe('b\n');
  });

  it("trusts the recheck job's result only for this patch, and links the leftovers issue", async () => {
    const calls: { url: string; body?: string }[] = [];
    const fetchImpl = fakeFetch(
      {
        [`GET ${LABELS}`]: [200, []],
        [`POST ${API}/repos/jbhirsh/app/labels`]: [201, {}],
        [`POST ${API}/repos/jbhirsh/app/pulls`]: [201, { number: 9, html_url: 'https://p/9' }],
        [`POST ${API}/repos/jbhirsh/app/issues/9/labels`]: [200, []],
        [`POST ${API}/repos/jbhirsh/app/issues`]: [201, { html_url: 'https://i/5' }],
      },
      calls,
    );
    const d = dir({
      'fix.patch': PATCH,
      'pr.md': '# Fix it\n\nBody',
      'findings.md': '# Rest\n\nZ',
    });
    const { sha256 } = await import('./recheck.ts');
    const result = JSON.stringify({
      status: 'passed',
      exit: 0,
      sha: sha256(PATCH),
      output: 'ok 3',
    });
    const out = await main(
      'publish',
      env({ DIR: d, RECHECK_RESULT: result, RECHECK_REQUIRED: 'true', ALLOWED: 'api/**' }),
      {
        fetchImpl,
        root: '/x',
        git: (...args) => (args[0] === 'diff' ? ':100644 100644 a b M\0api/_instagram.ts\0' : ''),
      },
    );
    expect(out).toMatchObject({ url: 'https://p/9', kind: 'pr' });
    const pr = JSON.parse(calls.find((c) => c.url.endsWith('/pulls'))?.body ?? '{}');
    expect(pr.body).toContain('ok 3');
    const issue = JSON.parse(calls.at(-1)?.body ?? '{}');
    expect(issue.body).toMatch(/^Claude's fix for the rest is in https:\/\/p\/9\./);

    const noRecheck = fakeFetch({
      [`GET ${LABELS}`]: [200, []],
      [`POST ${API}/repos/jbhirsh/app/labels`]: [201, {}],
      [`POST ${API}/repos/jbhirsh/app/issues`]: [201, { html_url: 'https://i/6' }],
    });
    // A pass for another patch proves nothing about this one.
    const other = JSON.stringify({ status: 'passed', exit: 0, sha: sha256('x'), output: '' });
    expect(
      await main(
        'publish',
        env({
          DIR: dir({ 'fix.patch': PATCH, 'pr.md': '# Fix it' }),
          RECHECK_RESULT: other,
          RECHECK_REQUIRED: 'true',
          ALLOWED: 'api/**',
        }),
        { fetchImpl: noRecheck, root: '/x', git: () => '' },
      ),
    ).toMatchObject({ url: 'https://i/6', kind: 'issue' });
  });

  it('throws on an API error and a bad command', async () => {
    const fetchImpl = fakeFetch({});
    await expect(main('find', env(), { fetchImpl })).rejects.toThrow('HTTP 404');
    await expect(main('nope', env(), { fetchImpl })).rejects.toThrow('usage');
    await expect(main('find', env({ LABEL: '' }), { fetchImpl })).rejects.toThrow(
      'LABEL is not set',
    );
  });
});
