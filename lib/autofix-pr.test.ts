import { describe, expect, it } from 'vitest';
import { isAutofixBranch, isAutofixPr } from './autofix-pr.ts';

const pr = {
  headRef: 'autofix/audit-knip-49433988105',
  labels: ['autofix-audit-knip'],
  headRepo: 'o/app',
  repo: 'o/app',
};

describe('isAutofixBranch', () => {
  it('takes the publisher’s branches only', () => {
    expect(isAutofixBranch('autofix/audit-knip-1')).toBe(true);
    expect(isAutofixBranch('claude/autofix/x')).toBe(false);
    expect(isAutofixBranch('autofix')).toBe(false);
    expect(isAutofixBranch('dependabot/npm_and_yarn/x')).toBe(false);
  });
});

describe('isAutofixPr', () => {
  it('takes an autofix branch with the publisher’s label in this repository', () => {
    expect(isAutofixPr(pr)).toBe(true);
  });
  it('refuses a person’s branch named like it, with no label', () => {
    expect(isAutofixPr({ ...pr, labels: [] })).toBe(false);
    expect(isAutofixPr({ ...pr, labels: ['bug'] })).toBe(false);
  });
  it('refuses a PR with no labels at all', () => {
    expect(isAutofixPr({ ...pr, labels: undefined })).toBe(false);
  });
  it('refuses a fork', () => {
    expect(isAutofixPr({ ...pr, headRepo: 'someone/app' })).toBe(false);
  });
  it('refuses another branch, even with the label', () => {
    expect(isAutofixPr({ ...pr, headRef: 'feature/x' })).toBe(false);
  });
});
