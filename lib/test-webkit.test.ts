import { webkit } from 'playwright';
import { describe, expect, it } from 'vitest';

describe("the tests' own webkit.launch", () => {
  it('is the one that kills, outside Stryker', () => {
    const replaced = webkit.launch.toString().includes('launchKillable');
    expect(replaced).toBe(process.env.STRYKER_MUTATOR_WORKER === undefined);
  });
});
