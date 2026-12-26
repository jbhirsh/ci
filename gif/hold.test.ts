import { afterEach, describe, expect, it, vi } from 'vitest';
import { hold } from './hold.ts';

describe('hold', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('holds for as long as it is asked, and no longer', async () => {
    vi.useFakeTimers();
    const done = vi.fn();
    const held = hold(800).then(done);
    await vi.advanceTimersByTimeAsync(799);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await held;
    expect(done).toHaveBeenCalledOnce();
  });
});
