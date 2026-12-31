// The script the page runs to measure itself is one string, put together from its parts.
import { describe, expect, it, vi } from 'vitest';

describe('the measuring script', () => {
  it('is text that holds each of its parts', async () => {
    // Loaded here, so a changed load is seen: a module another test loaded stays as it was.
    vi.resetModules();
    const { MEASURE } = await import('./measure.ts');
    expect(MEASURE).toContain('const tapOf');
    expect(MEASURE).toContain('const viewOf');
  });
});
