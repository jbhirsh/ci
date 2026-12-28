import { describe, expect, it } from 'vitest';
import { main } from './revisions-run.ts';

const REPO = 'o/r';
const A = 'a'.repeat(40);

describe('main', () => {
  it('takes the person’s token out of the environment before anything is called', () => {
    const env: Record<string, string | undefined> = {
      GITHUB_REPOSITORY: REPO,
      NUMBER: '5',
      UPLOAD_TOKEN: 'secret',
      BEFORE: A,
    };
    // No gh here: the first call fails, after the token has gone.
    try {
      main(env);
    } catch {
      // gh is not installed or not logged in: the environment is what matters.
    }
    expect(env.UPLOAD_TOKEN).toBeUndefined();
  });
});
