import { afterEach, describe, expect, it, vi } from 'vitest';
import { testFolder } from '../review/testApp.ts';
import { runAsScript } from '../lib/test-script.ts';
import { checkTriggers, describeWorkflow, STUB, triggerProblems } from './check-triggers.ts';
import type { Workflow } from './check-triggers.ts';

const wf = (file: string, name: string, events: string[], workflowRun?: string[]): Workflow => ({
  file,
  name,
  events,
  closeOnly: false,
  workflowRun,
});

describe('describeWorkflow, the name', () => {
  it('falls back to the file path for a name that is empty or only spaces, and keeps a real one', () => {
    expect(describeWorkflow('a.yml', { name: '   ', on: 'push' }).name).toBe('.github/workflows/a.yml');
    expect(describeWorkflow('a.yml', { name: '', on: 'push' }).name).toBe('.github/workflows/a.yml');
    expect(describeWorkflow('a.yml', { name: ' A ', on: 'push' }).name).toBe(' A ');
  });
});

describe('triggerProblems, the stub itself', () => {
  it('never asks the stub to list itself, whatever it runs on', () => {
    const workflows = [
      wf(STUB, 'Autofix', ['pull_request', 'workflow_run'], ['CI']),
      wf('ci.yml', 'CI', ['pull_request']),
    ];
    expect(triggerProblems(workflows, {})).toEqual([]);
    const target = [
      wf(STUB, 'Autofix', ['pull_request_target', 'workflow_run'], ['CI']),
      wf('ci.yml', 'CI', ['pull_request']),
    ];
    expect(triggerProblems(target, {})).toEqual([]);
  });
});

describe('checkTriggers, which files are workflows', () => {
  it('reads only files that end in .yml or .yaml', async () => {
    const yaml = (doc: unknown) => JSON.stringify(doc);
    const root = testFolder({
      [`.github/workflows/${STUB}`]: yaml({
        name: 'Autofix',
        on: { workflow_run: { workflows: ['CI'] } },
      }),
      '.github/workflows/ci.yml': yaml({ name: 'CI', on: 'pull_request' }),
      '.github/workflows/ci.yml.bak': 'not json at all',
      '.github/workflows/x.ymlx': 'not json either',
    });
    const { workflows } = await checkTriggers(root, { parse: JSON.parse });
    expect(workflows.map((w) => w.file)).toEqual(['ci.yml', STUB]);
  });
});

describe('the command line', () => {
  const file = new URL('./check-triggers.ts', import.meta.url).pathname;
  const yaml = (doc: unknown) => JSON.stringify(doc);
  const app = (listed: string[]) =>
    testFolder({
      'node_modules/yaml/package.json': JSON.stringify({ name: 'yaml', main: 'index.js' }),
      'node_modules/yaml/index.js': 'exports.parse = (text) => JSON.parse(text);',
      [`.github/workflows/${STUB}`]: yaml({
        name: 'Autofix',
        on: { workflow_run: { workflows: listed } },
      }),
      '.github/workflows/ci.yml': yaml({ name: 'CI', on: 'pull_request' }),
    });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('prints what it checked when every workflow is listed', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    expect(await runAsScript(file, [], { APP_ROOT: app(['CI']) })).toBe(0);
    expect(exit).not.toHaveBeenCalled();
    expect(log.mock.calls.map((c): unknown => c[0])).toEqual([
      'autofix triggers: CI (every pull-request workflow listed or exempt)',
    ]);
  });

  it('prints each problem as an error and exits 1', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('exit');
    });
    await expect(runAsScript(file, [], { APP_ROOT: app(['Nope', 'CI']) })).rejects.toThrow('exit');
    expect(exit).toHaveBeenCalledWith(1);
    expect(log.mock.calls.map((c): unknown => c[0])).toEqual([
      `::error::${STUB} lists "Nope", which no workflow is named`,
    ]);
  });
});
