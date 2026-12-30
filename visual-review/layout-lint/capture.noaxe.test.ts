// An app without axe-core fails the lint's capture loudly instead of going unscanned (ci#317).
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/app.ts', () => ({
  importFromApp: () => {
    return Promise.reject(new Error('Cannot find package'));
  },
}));

import { capture } from './capture.ts';
import type { Browser, Page } from './capture.ts';

describe('capture without axe-core in the app', () => {
  it('says what to add', async () => {
    const page = {
      goto: () => Promise.resolve(undefined),
      addStyleTag: () => Promise.resolve(undefined),
      mouse: { move: () => Promise.resolve(undefined) },
      evaluate: () => Promise.resolve({ width: 1, height: 1, items: [] }),
    } as unknown as Page;
    const open = () =>
      Promise.resolve({
        newPage: () => Promise.resolve(page),
        close: () => Promise.resolve(undefined),
      } as unknown as Browser);
    await expect(capture('http://x/', [], { width: 40, height: 40, open })).rejects.toThrow(
      "the app has no axe-core: add it as a devDependency (ci#317's axe scan)",
    );
  });
});
