import { describe, expect, it, vi } from 'vitest';
import { workTime } from './speed.ts';

describe('workTime', () => {
  it('times the work in a Node without the compiler', () => {
    expect(workTime()).toBeGreaterThan(0);
  });

  it('takes no preload from the Node that asks', () => {
    vi.stubEnv('NODE_OPTIONS', '--import=/no/such/preload.ts');
    expect(workTime()).toBeGreaterThan(0);
    vi.unstubAllEnvs();
  });

  it('gives no time for work that fails or prints none', () => {
    expect(workTime('process.exit(1)')).toBeNull();
    expect(workTime('console.log("x")')).toBeNull();
  });
});
