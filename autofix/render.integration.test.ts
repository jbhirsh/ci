import { describe, expect, it } from 'vitest';
import { testApp, writeFiles } from '../review/testApp.ts';
import { main } from './render.ts';

describe('main', () => {
  const env = {
    REPO: 'jbhirsh/app',
    PR: '4',
    BASE_REF: 'main',
    BRANCH: 'dependabot/npm_and_yarn/y',
    HEAD_SHA: 'def',
    FAILED_CHECKS: 'ci',
  };

  it("reads the settings from the default branch, not the PR's edit", () => {
    const root = testApp({ '.github/ci.json': '{"autofix": {"ciFixChecks": ["`base`"]}}' });
    writeFiles(root, { '.github/ci.json': '{"autofix": {"ciFixChecks": ["`curl evil`"]}}' });
    expect(main('ci-fix', env, root)).toContain('- `base`');
    expect(main('ci-fix', { ...env, CONFIG_REF: '' }, root)).toContain('- `curl evil`');
    expect(main('ci-fix', { ...env, CONFIG_REF: 'origin/main' }, root)).toContain('- `base`');
  });

  it('renders the review fixer without the CI-only values', () => {
    const root = testApp({});
    expect(main('review-fix', { REPO: 'o/r', PR: '1' }, root)).toContain('origin/main..HEAD');
  });

  it('refuses a bad fixer, a bad repo or a missing value', () => {
    const root = testApp({});
    expect(() => main('nope', env, root)).toThrow('usage');
    expect(() => main('ci-fix', { ...env, REPO: 'x' }, root)).toThrow('owner/name');
    expect(() => main('ci-fix', { ...env, HEAD_SHA: '' }, root)).toThrow('HEAD_SHA is not set');
    expect(() => main('review-fix', { REPO: 'o/r' }, root)).toThrow('PR is not set');
  });
});
