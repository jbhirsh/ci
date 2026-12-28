import { describe, expect, it } from 'vitest';
import { testFolder } from '../review/testApp.ts';
import { scheduledTasks, selftest } from './selftest.ts';

// Workflows written as JSON, which is YAML, so JSON.parse can stand in for
// the app's YAML parser.
const workflow = (doc: unknown) => JSON.stringify(doc);
const STUB = {
  name: 'Claude Auto-Fix PR Comments',
  on: { workflow_run: { workflows: ['CI', 'Claude Review'], types: ['completed'] } },
  jobs: { autofix: { steps: [{ uses: 'jbhirsh/ci/autofix@main' }] } },
};
const WORKFLOWS = {
  '.github/workflows/claude-autofix.yml': workflow(STUB),
  '.github/workflows/ci.yml': workflow({ name: 'CI', on: 'pull_request' }),
  '.github/workflows/claude-review.yml': workflow({ name: 'Claude Review', on: ['pull_request'] }),
};
const parse = { parse: JSON.parse };

describe('selftest', () => {
  it('passes an app with no settings, and one with its own checks', async () => {
    expect((await selftest(testFolder(WORKFLOWS), parse)).join('\n')).toContain('1 CI-fix check(s)');
    const root = testFolder({
      ...WORKFLOWS,
      'package.json': JSON.stringify({ scripts: { lint: 'eslint .', test: 'vitest' } }),
      Makefile: 'check:\n\tnpm run lint\n',
      '.github/ci.json': JSON.stringify({
        autofix: {
          ciFixChecks: ['`npm run lint`', '`npm test`'],
          reviewFixChecks: ['`make check`'],
        },
      }),
    });
    const log = (await selftest(root, parse)).join('\n');
    expect(log).toContain('2 CI-fix check(s), 1 review-fix check(s)');
    expect(log).toContain('commands: every listed check runs in the app');
    expect(log).toContain('review-fix prompt: renders');
    expect(log).toContain('triggers: CI, Claude Review; exempt: none');
  });
  it('fails on settings that do not parse', async () => {
    const root = testFolder({ ...WORKFLOWS, '.github/ci.json': '{"autofix": {"ciFixChecks": [1]}}' });
    await expect(selftest(root, parse)).rejects.toThrow('must be a list');
  });
  it('fails a check the app cannot run', async () => {
    const root = testFolder({
      ...WORKFLOWS,
      '.github/ci.json': JSON.stringify({ autofix: { ciFixChecks: ['`npm run lint`'] } }),
    });
    await expect(selftest(root, parse)).rejects.toThrow('no "lint" script');
  });
  it('fails a pull-request workflow missing from the trigger list', async () => {
    const root = testFolder({
      ...WORKFLOWS,
      '.github/workflows/e2e.yml': workflow({ name: 'E2E', on: { pull_request: null } }),
    });
    await expect(selftest(root, parse)).rejects.toThrow('e2e.yml ("E2E") runs on pull requests');
    const exempt = testFolder({
      ...WORKFLOWS,
      '.github/workflows/e2e.yml': workflow({ name: 'E2E', on: { pull_request: null } }),
      '.github/ci.json': JSON.stringify({ autofix: { exempt: { E2E: 'why' } } }),
    });
    expect((await selftest(exempt, parse)).join('\n')).toContain('exempt: E2E');
  });
  it("skips the trigger check while the app's autofix isn't this action", async () => {
    const root = testFolder({
      ...WORKFLOWS,
      '.github/workflows/claude-autofix.yml': workflow({ ...STUB, jobs: {} }),
      '.github/workflows/e2e.yml': workflow({ name: 'E2E', on: 'pull_request' }),
    });
    expect((await selftest(root, parse)).join('\n')).toContain('triggers: not checked');
    expect((await selftest(testFolder({}), parse)).join('\n')).toContain('triggers: not checked');
  });
});

describe('scheduledTasks', () => {
  const settings = {
    ciFixChecks: ['`npm test`'],
    reviewFixChecks: [],
    cannotRun: [],
    exempt: {},
    advisor: null,
  };
  const step = (task: string) =>
    `jobs:\n  fix:\n    steps:\n      - uses: jbhirsh/ci/autofix/scheduled@main\n        with:\n          name: x\n${task}`;
  it('renders each task a workflow names', () => {
    const root = testFolder({
      '.github/workflows/canary.yml': step('          task: .github/autofix/x.md\n'),
      '.github/autofix/x.md': 'The task.',
    });
    expect(scheduledTasks(root, settings)).toEqual([
      expect.stringMatching(/^scheduled \(canary\.yml\): \.github\/autofix\/x\.md renders/),
    ]);
  });
  it("reads a task from this repo's tree for a workflow call with task_from: ci", () => {
    const root = testFolder({
      '.github/workflows/sweep.yml':
        'jobs:\n  autofix:\n    uses: jbhirsh/ci/.github/workflows/scheduled-autofix.yml@main\n    with:\n      task_from: ci\n      task: autofix/scheduled/prompt.md\n  other:\n    uses: x/y@v1\n    with:\n      task: nope.md\n',
    });
    expect(scheduledTasks(root, settings)).toEqual([
      expect.stringMatching(/^scheduled \(sweep\.yml\): autofix\/scheduled\/prompt\.md renders/),
    ]);
  });
  it('fails a missing task, or a step naming none', () => {
    const missing = testFolder({
      '.github/workflows/canary.yml': step('          task: .github/autofix/x.md\n'),
    });
    expect(() => scheduledTasks(missing, settings)).toThrow("doesn't exist");
    const none = testFolder({ '.github/workflows/canary.yml': step('') });
    expect(() => scheduledTasks(none, settings)).toThrow('names no task');
  });
  it('passes an app with no workflows', () => {
    expect(scheduledTasks(testFolder({}), settings)).toEqual([]);
  });
});
