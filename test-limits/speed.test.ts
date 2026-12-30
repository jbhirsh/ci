import { describe, expect, it, vi } from 'vitest';
import { factorOf, MOST, REFERENCE_MS, speedFactor } from './speed.ts';

describe('factorOf', () => {
  it('is 1 on a usual runner or a faster one', () => {
    expect(factorOf(REFERENCE_MS)).toBe(1);
    expect(factorOf(1)).toBe(1);
  });

  it('grows less than the work’s time does, to two places', () => {
    expect(factorOf(REFERENCE_MS * 1.5)).toBe(1.33);
  });

  it('stops at the most it may stretch', () => {
    expect(factorOf(REFERENCE_MS * 100)).toBe(MOST);
  });
});

describe('speedFactor', () => {
  it('says what it measured', () => {
    const log = vi.fn();
    expect(speedFactor(() => REFERENCE_MS * 1.5, log)).toBe(1.33);
    expect(log).toHaveBeenCalledWith("test-limits: this runner's work took 23 ms, a factor of 1.33");
  });

  it('stretches nothing when the runner can’t be timed, and warns', () => {
    const log = vi.fn();
    expect(speedFactor(() => null, log)).toBe(1);
    expect(log.mock.calls[0][0]).toContain('::warning::');
  });
});
