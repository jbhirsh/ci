import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { realGit } from './source.ts';

describe('realGit', () => {
  // In git's own words, whatever the machine's language.
  beforeEach(() => {
    vi.stubEnv('LC_ALL', 'C');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("gives git's output as text, however long, and throws with git's error", () => {
    // Usage runs to a few kilobytes: more than a small buffer holds.
    const usage = realGit(['--help']);
    expect(typeof usage).toBe('string');
    expect(usage.length).toBeGreaterThan(1024);
    expect(usage).toMatch(/^usage: git /);
    expect(() => realGit(['no-such-command'])).toThrow(/not a git command/);
  });
});
