import { describe, expect, it } from 'vitest';
import { placeholders } from '../review/template.ts';
import { renderPrompt, template } from './render.ts';

const settings = {
  ciFixChecks: ['`npm run lint`', '`npx vitest run --coverage`'],
  reviewFixChecks: ['`make check` (lint, typecheck, tests)'],
  cannotRun: ['visual regression', 'mutation testing'],
  exempt: {},
  advisor: null,
};
const run = { repo: 'jbhirsh/app', pr: '9', base: 'main', repoDir: '/r' };

describe('the templates', () => {
  it('ask only for the values render.ts gives', () => {
    const given = [
      'repo',
      'owner',
      'name',
      'pr',
      'base',
      'repoDir',
      'branch',
      'head',
      'failedChecks',
      'checks',
      'cannotRun',
    ];
    for (const fixer of ['ci-fix', 'review-fix'] as const) {
      for (const name of placeholders(template(fixer))) expect(given).toContain(name);
    }
  });
});

describe('renderPrompt', () => {
  it("fills the CI fixer's prompt with the run and the app's checks", () => {
    const prompt = renderPrompt('ci-fix', settings, {
      ...run,
      branch: 'dependabot/npm_and_yarn/x',
      head: 'abc123',
      failedChecks: 'ci, E2E Tests (Playwright)',
    });
    expect(prompt).toContain('FAILED CHECKS: ci, E2E Tests (Playwright)');
    expect(prompt).toContain('- `npm run lint`\n- `npx vitest run --coverage`\n');
    expect(prompt).toContain("can't run here (visual regression, mutation testing)");
    expect(prompt).toContain('git push origin HEAD:dependabot/npm_and_yarn/x');
    expect(prompt).toContain('gh run list --commit abc123');
  });
  it("fills the review fixer's prompt with the repo's owner and name", () => {
    const prompt = renderPrompt('review-fix', settings, run);
    expect(prompt).toContain('repository(owner:"jbhirsh", name:"app")');
    expect(prompt).toContain('pullRequest(number: 9)');
    expect(prompt).toContain('only if `node_modules` is missing)\n- `make check` (lint, typecheck, tests)\n');
    expect(prompt).toContain('rebase -i --autosquash origin/main');
  });
});
