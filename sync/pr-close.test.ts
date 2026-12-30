import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { matches } from '../lib/match.ts';
import { leavesScreens } from '../ui-scope/scope.ts';
import type { Workflow } from '../lib/test-workflow-yaml.ts';

const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');
const doc = (file: string) => parse(read(file)) as Workflow;
const canonical = doc('./callers/pr-close.yml');
const groups: string[] = canonical.jobs.cancel.strategy.matrix.group;

/** This repo's workflows and every copy the apps are sent. */
const workflows = [
  '../.github/workflows/',
  './callers/',
  '../gif/callers/',
  './variants/BoardGames/',
  './variants/sift/',
]
  .flatMap((dir) => readdirSync(new URL(dir, import.meta.url)).map((file) => `${dir}${file}`))
  .filter((file) => file.endsWith('.yml'));

/** A check's concurrency groups, when it runs on a PR, follows a run or is called. */
function groupsOf(file: string): string[] {
  const workflow = doc(file);
  const on = JSON.stringify(workflow.on);
  if (file.endsWith('pr-close.yml') || !/pull_request|workflow_run|workflow_call/.test(on)) return [];
  const held = [workflow, ...Object.values<{ concurrency?: { group: string } }>(workflow.jobs ?? {})];
  return held.flatMap((h) =>
    h.concurrency ? [h.concurrency.group.replace('${{ github.workflow }}', workflow.name)] : [],
  );
}

/** A queue for the repository or a branch’s reports: no PR’s own check. */
const SHARED = /^(rerun-unstarted|review-green$|sync-files-|readme-screenshots|job-reports-)/;

/** Left to cancel-older, which checks what a group name can't (pr-close.yml's header). */
const LEFT = /^(claude-autofix-|pr-gif-attach-)/;

describe('the run that cancels a PR’s replaced checks', () => {
  it("is this repo's own, apart from nothing", () => {
    expect(read('./callers/pr-close.yml')).toBe(read('../.github/workflows/pr-close.yml'));
  });

  it('runs on a close or a push, holds no token and takes no runner', () => {
    expect(canonical.on).toEqual({
      pull_request: { types: ['closed'] },
      push: { branches: ['**', '!main'], paths: expect.any(Array) as unknown },
    });
    expect(canonical.jobs.cancel.if).toBe("github.event.action == 'closed'");
    expect(canonical.permissions).toEqual({});
    expect(canonical.jobs.cancel.concurrency).toEqual({ group: '${{ matrix.group }}', 'cancel-in-progress': true });
    expect(canonical.jobs.cancel.uses).toBe('jbhirsh/ci/.github/workflows/no-op.yml@main');
    expect(doc('../.github/workflows/no-op.yml').jobs.nothing.if).toBe("github.event_name == 'never'");
  });

  it('joins the screenshots’ group on a push, as a run that a replacement leaves no check for', () => {
    const { group } = canonical.concurrency;
    expect(group).toContain("github.event_name == 'push' && github.run_attempt == 1");
    expect(group).toContain("format('visual-shots-{0}', github.ref)");
    expect(group).toContain("|| format('pr-close-{0}', github.run_id)");
    expect(canonical.concurrency['cancel-in-progress']).toBe(true);
    expect(groups.some((g) => g.startsWith('visual-shots-refs/heads/${{'))).toBe(true);
    expect(Object.keys(canonical.jobs)).toEqual(['cancel']);
  });

  it.each([
    'src/App.tsx',
    'package.json',
    'e2e/visual.spec.ts',
    'e2e/coverage/coverage.spec.ts',
    'e2e/fixtures.ts',
    '.github/workflows/visual-shots.yml',
    'src/App.test.tsx',
    'src/__tests__/a.ts',
    'e2e/phone.spec.ts',
    'api/_api.ts',
    'README.md',
    '.github/workflows/ci.yml',
    '.claude/settings.json',
  ])('cancels the screenshots on a push of %s only when it can change one', (file) => {
    // GitHub's own rule: the last pattern that matches decides.
    const matching = (glob: string) => glob === '**' || matches(file, glob.replace(/^!/, ''));
    const last = (canonical.on.push.paths as string[]).filter(matching).at(-1);
    const target = { workflow: '.github/workflows/visual-shots.yml', shots: true };
    expect(!last?.startsWith('!')).toBe(!leavesScreens(file, target));
  });

  it('names only groups of this PR, so never a main run or another close', () => {
    for (const group of groups) {
      expect(group).toMatch(/github\.event\.pull_request\.(number|head\.ref)/);
      expect(group).not.toContain('github.ref');
      expect(group).not.toContain('-closed');
    }
  });

  it('leaves alone a paid fix, pictures by hand and what a commit names', () => {
    for (const group of groups) {
      expect(group).not.toMatch(LEFT);
      expect(group).not.toContain('head.sha');
    }
  });

  it('has a line for each group a check here or in a synced copy uses', () => {
    const missing = workflows
      .flatMap((file) => groupsOf(file).map((group) => ({ file, prefix: group.split('${{')[0]! })))
      .filter(({ prefix }) => !SHARED.test(prefix) && !LEFT.test(prefix) && !groups.some((g) => g.startsWith(prefix)));
    expect(missing, 'add a line to sync/callers/pr-close.yml for each:').toEqual([]);
  });
});
