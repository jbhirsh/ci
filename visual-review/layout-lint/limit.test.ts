import { describe, expect, it } from 'vitest';
import { JOBS, limited } from './limit.ts';

describe('limited', () => {
  it('runs no more than JOBS tasks at once, every one of them, in the order asked', async () => {
    let now = 0;
    let most = 0;
    const started: number[] = [];
    const release: (() => void)[] = [];
    const tasks = Array.from({ length: JOBS + 3 }, (_, n) =>
      limited(async () => {
        started.push(n);
        now++;
        most = Math.max(most, now);
        await new Promise<void>((go) => release.push(go));
        now--;
        return n;
      }),
    );
    // the first JOBS are running, the rest wait for one to finish
    expect(started).toEqual(Array.from({ length: JOBS }, (_, n) => n));
    while (release.length) {
      release.shift()?.();
      await Promise.resolve();
      await Promise.resolve();
    }
    expect(await Promise.all(tasks)).toEqual(Array.from({ length: JOBS + 3 }, (_, n) => n));
    expect(most).toBe(JOBS);
    expect(started).toEqual(Array.from({ length: JOBS + 3 }, (_, n) => n));
  });

  it('gives its place to the next task when one throws', async () => {
    await expect(
      limited(() => {
        return Promise.reject(new Error('boom'));
      }),
    ).rejects.toThrow('boom');
    expect(await limited(() => Promise.resolve('next'))).toBe('next');
  });
});
