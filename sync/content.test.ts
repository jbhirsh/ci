// The synced workflows, linted here since the sync imports no package. It runs only from a
// CI-passed commit, so failures never reach apps. Against jobs lint apps' copies too.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { lintWorkflow, targetsIn } from '../lint/actions.ts';
import { writeFiles } from '../review/testApp.ts';
import { APPS, CI_ROOT, loadManifest, resolve } from './manifest.ts';
import type { Workflow } from '../lib/test-workflow-yaml.ts';

/**
 * Workflows a synced PR GIF attach caller may wait for that the sync doesn't write (sift's own CI).
 */
const OWN_WORKFLOWS = { sift: ['CI'] } as Record<string, string[]>;

/** The workflows an app would hold, and their names. */
function syncedWorkflows(ciRoot: string, app: string) {
  const workflows = resolve(loadManifest(ciRoot), app)
    .filter((file) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(file.path))
    .map((file) => ({ file, doc: parse(readFileSync(path.join(ciRoot, file.source), 'utf8')) as Workflow }));
  // GitHub names a workflow with no `name:` by its path.
  const names = new Set([
    ...(OWN_WORKFLOWS[app] ?? []),
    ...workflows.map(({ file, doc }) => String(doc?.name ?? file.path)),
  ]);
  return { workflows, names };
}

/**
 * What lint/actions.ts finds wrong with the workflows an app would hold.
 */
function lintSynced(ciRoot: string, app: string) {
  const { workflows, names } = syncedWorkflows(ciRoot, app);
  return workflows.flatMap(({ file, doc }) =>
    lintWorkflow(file.source, doc, targetsIn(ciRoot), names).map((p) => `${p} (for ${file.path})`),
  );
}

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('the workflows the sync writes', () => {
  // A test for each workflow, as an app holds dozens.
  describe.each(APPS)('for %s', (app) => {
    const { workflows, names } = syncedWorkflows(CI_ROOT, app);
    it.each(workflows)('$file.path fits what it calls', ({ file, doc }) => {
      expect(lintWorkflow(file.source, doc, targetsIn(CI_ROOT), names)).toEqual([]);
    });
  });

  it("would fail a call that names nothing, and an attach caller's missing workflow", () => {
    const root = mkdtempSync(path.join(tmpdir(), 'ci-'));
    temps.push(root);
    writeFiles(root, {
      'sync/manifest.json': JSON.stringify({
        files: [
          { path: '.github/workflows/a.yml', source: 'sync/callers/a.yml', apps: ['BoardGames'] },
          { path: '.github/workflows/b.yml', source: 'sync/callers/b.yml', apps: ['BoardGames'] },
        ],
        unsynced: [],
      }),
      'sync/callers/a.yml': 'name: A\non: push\njobs:\n  a:\n    uses: jbhirsh/ci/.github/workflows/nothing.yml@main\n',
      'sync/callers/b.yml': readFileSync(path.join(CI_ROOT, 'sync/variants/sift/pr-gif-attach.yml'), 'utf8'),
    });
    expect(lintSynced(root, 'BoardGames')).toEqual([
      'sync/callers/a.yml: job a: jbhirsh/ci/.github/workflows/nothing.yml@main names nothing here (for .github/workflows/a.yml)',
      expect.stringMatching(
        /^sync\/callers\/b\.yml: job gif: workflow_run waits for "CI", which no workflow of the app is named/,
      ),
      expect.stringMatching(/names nothing here \(for \.github\/workflows\/b\.yml\)$/),
    ]);
  });
});
