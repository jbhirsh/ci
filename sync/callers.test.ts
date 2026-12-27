import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const doc = (file: string) => parse(readFileSync(new URL(file, import.meta.url), 'utf8'));

const canonical = doc('./callers/pr-description.yml');

describe('the canonical PR description caller', () => {
  it("is this repo's own check, apart from its comments", () => {
    // The apps' copy and this repo's must run the same check the same way.
    expect(canonical).toEqual(doc('../.github/workflows/pr-description.yml'));
  });

  it('is a gating check that reports on every PR and runs only our own code', () => {
    expect(canonical.name).toBe('PR description');
    expect(canonical.jobs.description.name).toBe('Description Check');
    expect(canonical.permissions).toEqual({});
    // A required check has no trigger-level `paths:` filter: a filtered-out
    // workflow never reports, so the check would wait forever.
    for (const trigger of Object.values(canonical.on)) {
      expect(trigger).not.toHaveProperty('paths');
      expect(trigger).not.toHaveProperty('paths-ignore');
    }
    // It holds a token that can cancel runs, so no step may run the PR's code.
    expect(canonical.jobs.description.permissions).toEqual({ actions: 'write', 'pull-requests': 'read' });
    expect(canonical.jobs.description.steps).toEqual([
      { uses: 'jbhirsh/ci/cancel-older@main' },
      { uses: 'jbhirsh/ci/pr-template@main', with: { 'delete-older-runs': true } },
    ]);
  });
});

describe('the checks that take turns on a description', () => {
  it.each([
    ['./callers/pr-screens.yml', 'screens'],
    ['./callers/pr-description.yml', ''],
  ])('%s queues every run, so none shows as cancelled', (file, job) => {
    const read = doc(file);
    expect((job ? read.jobs[job] : read).concurrency).toMatchObject({ 'cancel-in-progress': false, queue: 'max' });
  });
});

describe('the run of a close', () => {
  it.each(['./callers/pr-description.yml', '../.github/workflows/pr-description.yml'])(
    '%s takes its own turn, so its cleanup waits behind no earlier run',
    (file) => {
      expect(doc(file).concurrency).toMatchObject({
        group: expect.stringContaining("github.event.action == 'closed' && '-closed' || ''"),
      });
    },
  );
});
