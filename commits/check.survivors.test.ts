import { beforeEach, describe, expect, it, vi } from 'vitest';

// Loaded afresh for each test, or Stryker would miss changes to its constants.
let body: (typeof import('./check.ts'))['body'];
let problems: (typeof import('./check.ts'))['problems'];
beforeEach(async () => {
  vi.resetModules();
  ({ body, problems } = await import('./check.ts'));
});

const on = (subject: string) =>
  problems({ sha: 'a', login: 'j', parents: 1, message: `${subject}\n\nBecause it is needed.\n` });
const squash = 'squash this into the commit it patches.';
const patchUp = 'say what it changes, or squash it into the commit it patches.';

describe('subjects that are only a reply to review', () => {
  it.each([
    'Address review',
    'Address suggestion',
    'Address comment',
    'Address nit',
    'Address review comment',
    'Address review suggestion',
    'Address review nit',
    'Address comments from review',
    'Address comments from code review',
    'Fix from review',
    'Fixes from code review',
    'Respond to feedback.',
  ])('squashes %j', (subject) => {
    expect(on(subject)).toEqual([squash]);
  });

  it.each([
    'Why address review',
    'Then fix from review',
    'Plan: address review',
    'Handle oops cases',
    'Rework fixup! flow',
  ])('leaves %j as a subject that says something', (subject) => {
    expect(on(subject)).toEqual([]);
  });
});

describe('subjects that are only a patch-up', () => {
  it.each(['Correct typo', 'Fix format', 'Fix type', 'Fix test', 'Fixed tests.', 'Correct the build'])(
    'asks what %j changes',
    (subject) => {
      expect(on(subject)).toEqual([patchUp]);
    },
  );
  it('leaves a subject that goes on', () => {
    expect(on('Please fix typo')).toEqual([]);
    expect(on('Fix typo handling')).toEqual([]);
  });
});

describe('the trailer block', () => {
  it('reads a trailer only from the start of a line', () => {
    const message = 'Subject\n\nBody para.\n\nCo-Authored-By: a\nfoo bar Key: v';
    expect(body(message)).toBe('Body para.\n\nCo-Authored-By: a\nfoo bar Key: v');
  });
  it('knows a trailer by its name at the start of a line', () => {
    expect(body('Subject\n\nNote: co-authored-by: x')).toBe('Note: co-authored-by: x');
    expect(body('Subject\n\nCo-authored-by: x')).toBe('');
  });
});
