import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { gitIn } from '../sync/sync.ts';

describe('git under test', () => {
  // vitest.config.ts sets GIT_ALLOW_PROTOCOL: a broken test or mutant can't push to GitHub.
  it('refuses a GitHub address before it connects', () => {
    expect(() => execFileSync('git', ['ls-remote', 'https://github.com/jbhirsh/sift.git'], { stdio: 'pipe' })).toThrow(
      /transport 'https' not allowed/,
    );
  });

  it("refuses it through sync's git too, which drops the other GIT_* variables", () => {
    expect(() => gitIn(process.cwd())(['ls-remote', 'https://github.com/jbhirsh/sift.git'])).toThrow(
      /transport 'https' not allowed/,
    );
  });

  it('sends gh to a proxy that is not there', () => {
    expect(process.env.HTTPS_PROXY).toBe('http://127.0.0.1:9');
  });
});
