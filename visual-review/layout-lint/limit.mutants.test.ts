import { afterEach, describe, expect, it, vi } from 'vitest';

const was = process.env.LINT_JOBS;
afterEach(() => {
  if (was === undefined) delete process.env.LINT_JOBS;
  else process.env.LINT_JOBS = was;
  vi.resetModules();
});

const jobs = async () => {
  vi.resetModules();
  return (await import('./limit.ts')).JOBS as number;
};

describe('JOBS', () => {
  it('is what LINT_JOBS says, even over 4', async () => {
    process.env.LINT_JOBS = '7';
    expect(await jobs()).toBe(7);
  });
  it('is at least 1, and at most 4 when nothing says more', async () => {
    delete process.env.LINT_JOBS;
    const n = await jobs();
    expect(n).toBeGreaterThanOrEqual(1);
    expect(n).toBeLessThanOrEqual(4);
    process.env.LINT_JOBS = '0';
    expect(await jobs()).toBeLessThanOrEqual(4);
    process.env.LINT_JOBS = '-3';
    expect(await jobs()).toBe(1);
  });
});
