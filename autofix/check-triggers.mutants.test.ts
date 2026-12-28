import { describe, expect, it } from 'vitest';
import { describeWorkflow, STUB, triggerProblems } from './check-triggers.ts';
import type { Workflow } from './check-triggers.ts';

const wf = (file: string, name: string, events: string[], workflowRun?: string[]): Workflow => ({
  file,
  name,
  events,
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
