import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import type { Workflow } from '../lib/test-workflow-yaml.ts';

const doc = (file: string) => parse(readFileSync(new URL(file, import.meta.url), 'utf8')) as Workflow;

const canonical = doc('./callers/claude-review.yml');
const own = doc('../.github/workflows/claude-review.yml');

describe('the canonical Claude Review caller', () => {
  it('keeps the required check name and reports on every PR', () => {
    expect(canonical.jobs.review.name).toBe('Claude Review');
    // A required check has no trigger-level `paths:` filter: a filtered-out
    // workflow never reports, so the check would wait forever.
    for (const trigger of Object.values(canonical.on)) {
      expect(trigger).not.toHaveProperty('paths');
      expect(trigger).not.toHaveProperty('branches');
    }
  });

  it('starts on the events review/draft.ts decides over', () => {
    // A draft skip and the label need ready_for_review and labeled to start a run.
    expect(canonical.on.pull_request.types).toEqual(
      expect.arrayContaining(['opened', 'synchronize', 'ready_for_review', 'labeled']),
    );
  });

  it('calls the shared review action', () => {
    expect(canonical.jobs.review.steps[0].uses).toBe('jbhirsh/ci/review@main');
  });
});

describe('one review per version (ci#464)', () => {
  it('lets the review read earlier check runs', () => {
    expect(canonical.jobs.review.permissions.checks).toBe('read');
  });
  it('never cancels a running review for a re-run or for marking ready', () => {
    expect(canonical.concurrency['cancel-in-progress']).toBe(
      "${{ github.run_attempt == 1 && github.event.action != 'ready_for_review' }}",
    );
    expect(own.concurrency).toEqual(canonical.concurrency);
  });
});
