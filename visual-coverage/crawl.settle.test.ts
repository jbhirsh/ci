import { describe, it, expect, vi } from 'vitest';
import type { Page } from 'playwright';
import { replay } from './crawl.ts';
import { settle } from './settle.ts';

vi.mock('./settle.ts', () => ({ settle: vi.fn(async () => {}), watch: vi.fn(async () => {}), beforeClick: vi.fn() }));

describe('a load with saved data', () => {
  // Storage already as wanted, or changed and so loaded again.
  it.each([false, true])('settles when storage changed: %s', async (changed) => {
    vi.mocked(settle).mockClear();
    const page = {
      goto: async () => ({ headers: () => ({ 'content-type': 'text/html' }) }),
      evaluate: async () => changed,
    } as unknown as Page;
    await replay(page, 'http://app.test', '/', { steps: [], seams: { saved: { key: 'value' } }, saved: true });
    expect(settle).toHaveBeenCalledOnce();
  });
});
