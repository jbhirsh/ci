import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { testFolder } from '../../review/testApp.ts';
import { placeholders } from '../../review/template.ts';
import { readFileSync } from 'node:fs';
import { MAX_REPORT, main, recheckText, renderPrompt } from './prompt.ts';

const settings = {
  ciFixChecks: ['`npm run lint`', '`npm test`'],
  reviewFixChecks: [],
  cannotRun: [],
  exempt: {},
  advisor: null,
};
const run = {
  repo: 'jbhirsh/app',
  name: 'instagram',
  base: 'main',
  repoDir: '/r',
  outDir: '/tmp/out',
  task: 'Read posts. Fix only `api/_instagram.ts`.\n',
  report: '# Instagram canary\n\nFailed.\n',
};

describe('prompt.md', () => {
  it('asks only for the values prompt.ts gives', () => {
    const text = readFileSync(path.join(import.meta.dirname, 'prompt.md'), 'utf8');
    const given = ['repo', 'name', 'base', 'repoDir', 'outDir', 'task', 'report', 'checks', 'access', 'recheck'];
    for (const name of placeholders(text)) expect(given).toContain(name);
  });
});

describe('renderPrompt', () => {
  it("fills in the report, the app's task and its checks", () => {
    const prompt = renderPrompt(settings, run);
    expect(prompt).toContain('CHECK: instagram');
    expect(prompt).toContain('# Instagram canary\n\nFailed.');
    expect(prompt).toContain('Fix only `api/_instagram.ts`.');
    expect(prompt).toContain('   - `npm run lint`\n   - `npm test`');
    expect(prompt).toContain('`/tmp/out/pr.md`');
    expect(prompt).toContain('`/tmp/out/findings.md`');
    expect(prompt).toContain('no `gh` and no web.');
    expect(prompt).not.toContain('a job without you applies your change');
  });
  it('tells a pass with the web its limits, and names the recheck', () => {
    const prompt = renderPrompt(settings, {
      ...run,
      web: true,
      maxSearches: 40,
      recheck: 'npm run x',
    });
    expect(prompt).toContain('at most 40 searches');
    expect(prompt).toContain("a stranger's words");
    expect(prompt).toContain('fresh checkout of `main` and runs:\n\n```sh\nnpm run x\n```');
  });
  it('trims the task, the report and the recheck', () => {
    const exact = { ...run, task: 'Fix it.', report: 'Failed.', recheck: 'npm run x' };
    const loose = { ...run, task: '\nFix it.\n', report: '\nFailed.\n', recheck: ' npm run x\n' };
    expect(renderPrompt(settings, loose)).toBe(renderPrompt(settings, exact));
    expect(recheckText(' \n')).toBe('');
  });
  it('cuts a long report, saying so', () => {
    const prompt = renderPrompt(settings, { ...run, report: 'x'.repeat(MAX_REPORT + 5) });
    expect(prompt).toContain(`(cut at ${MAX_REPORT} characters)`);
    expect(prompt).not.toContain('x'.repeat(MAX_REPORT + 1));
    expect(renderPrompt(settings, { ...run, report: 'x'.repeat(MAX_REPORT) })).not.toContain('(cut at');
  });
});

describe('main', () => {
  const app = () => {
    const root = testFolder({
      '.github/autofix/instagram.md': 'The task.\n',
      '.github/ci.json': JSON.stringify({ autofix: { ciFixChecks: ['`npm run mine`'] } }),
    });
    const report = path.join(root, '..', `${path.basename(root)}-report.md`);
    writeFileSync(report, 'The report.');
    return { root, report };
  };
  const env = (root: string, report: string, over: Record<string, string> = {}) => ({
    REPO: 'jbhirsh/app',
    NAME: 'instagram',
    TASK: '.github/autofix/instagram.md',
    REPORT_FILE: report,
    OUT_DIR: '/tmp/out',
    ...over,
  });
  it("renders from the app's files", () => {
    const { root, report } = app();
    const prompt = main(env(root, report), root);
    expect(prompt).toContain('The task.');
    expect(prompt).toContain('The report.');
    expect(prompt).toContain('on `main` failed');
    expect(prompt).toContain('   - `npm run mine`');
    expect(prompt).toContain('no `gh` and no web.');
    expect(prompt).not.toContain('a job without you applies your change');
  });
  it('gives the recheck, and from 1 to 100 searches', () => {
    const { root, report } = app();
    const searches = (count: string) =>
      main(env(root, report, { WEB: 'true', MAX_SEARCHES: count, RECHECK: 'npm run again' }), root);
    expect(searches('1')).toContain('at most 1 searches');
    expect(searches('100')).toContain('at most 100 searches');
    expect(searches('1')).toContain('```sh\nnpm run again\n```');
    expect(() => searches('101')).toThrow('MAX_SEARCHES must be 1 to 100, not 101');
  });
  it('refuses a bad repo, name or task path', () => {
    const { root, report } = app();
    expect(() => main(env(root, report, { REPO: 'x' }), root)).toThrow('REPO must be');
    expect(() => main(env(root, report, { REPO: '/o/r' }), root)).toThrow('REPO must be');
    expect(() => main(env(root, report, { REPO: 'o/r/x' }), root)).toThrow('REPO must be');
    expect(() => main(env(root, report, { NAME: 'Bad Name' }), root)).toThrow('NAME must be');
    expect(() => main(env(root, report, { TASK: '../x.md' }), root)).toThrow('TASK must be a file in the app');
    expect(() => main(env(root, report, { OUT_DIR: '' }), root)).toThrow('OUT_DIR is not set');
    expect(() => main(env(root, report, { MAX_SEARCHES: '0' }), root)).toThrow('MAX_SEARCHES');
    expect(() => main(env(root, report, { TASK_FROM: 'ci', TASK: '../x.md' }), root)).toThrow(
      'TASK must be a file in the ci repo',
    );
  });
  it("reads a task from this repo's tree with TASK_FROM=ci", () => {
    const { root, report } = app();
    const prompt = main(env(root, report, { TASK_FROM: 'ci', TASK: 'autofix/scheduled/prompt.md', WEB: 'true' }), root);
    expect(prompt).toContain('## 1. Find the cause');
    expect(prompt).toContain('at most 5 searches');
  });
});
