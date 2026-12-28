import { describe, expect, it } from 'vitest';
import { sameAs } from './same-as.ts';
import type { Api } from '../lib/comment.ts';

const SHA = 'a'.repeat(40);

describe('sameAs', () => {
  const kept =
    (...names: string[]): Api =>
    (method, route) => {
      expect(`${method} ${route}`).toBe('GET repos/o/r/actions/runs/7/artifacts?per_page=100&page=1');
      return { artifacts: names.map((name) => ({ name })) };
    };

  it('is the commit the run named', () => {
    expect(sameAs(kept('junit', `visual-shots-same-as-${SHA}`), 'o/r', 7)).toBe(SHA);
  });

  it('is none for a run with its own shots, or a name that holds no whole commit', () => {
    const names = ['visual-shots', `visual-shots-same-as-${SHA}0`, `x-visual-shots-same-as-${SHA}`];
    expect(sameAs(kept(...names), 'o/r', 7)).toBeNull();
    expect(sameAs(kept(), 'o/r', 7)).toBeNull();
  });
});
