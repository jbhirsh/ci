import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const read = (name: string) => readFileSync(new URL(name, import.meta.url), 'utf8');
const action: { runs: { steps: { uses?: string; env?: Record<string, string>; run?: string }[] } } = parse(
  read('./action.yml'),
) as { runs: { steps: { uses?: string; env?: Record<string, string>; run?: string }[] } };
const script = read('./check-body.ts');

describe('the PR description action', () => {
  const checkStep = action.runs.steps.find((step) => step.run);

  it('passes the check every variable its run() reads, each from the PR event', () => {
    const wanted = new Set([...script.matchAll(/\benv\.(PR_[A-Z_]+)/g)].map((m) => m[1]));
    expect(wanted.size).toBeGreaterThan(0);
    const { GH_TOKEN, ...passed } = checkStep?.env ?? {};
    expect(new Set(Object.keys(passed))).toEqual(wanted);
    expect(GH_TOKEN).toBe('${{ github.token }}');
    for (const value of Object.values(passed)) {
      expect(value).toMatch(/^\$\{\{ github\.event\.(pull_request\.)?[a-z_.]+ \}\}$/);
    }
  });

  // The check's token reads only what is public; the clean-up's deletes runs, and the last step's
  // starts visual review.
  it('runs with no checkout, and only the last two steps write with its token', () => {
    expect(checkStep?.run).toBe('node "$GITHUB_ACTION_PATH/check-body.ts"');
    const runs = action.runs.steps.filter((step) => step.run);
    expect(runs.map((step) => step.run)).toEqual([
      checkStep?.run,
      'node "$GITHUB_ACTION_PATH/older-runs.ts"',
      'node "$GITHUB_ACTION_PATH/../visual-review/start.ts"',
    ]);
    expect(runs[2]).toMatchObject({ if: expect.stringContaining("github.actor != 'dependabot[bot]'") as unknown });
    expect(runs[1]).toMatchObject({ if: expect.stringContaining("inputs.delete-older-runs == 'true'") as unknown });
    expect(JSON.stringify(action.runs)).not.toMatch(/checkout|secrets\./);
  });
});
