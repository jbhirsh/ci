import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { leavesScreens } from './scope.ts';

const segment = fc.stringMatching(/^[a-zA-Z0-9_-]{1,8}$/);

describe('leavesScreens, for any path', () => {
  it('never throws', async () => {
    await fc.assert(
      fc.property(fc.string(), (file) => {
        expect(typeof leavesScreens(file)).toBe('boolean');
      }),
    );
  });

  it('is false for any component under src/', async () => {
    await fc.assert(
      fc.property(segment, (name) => {
        expect(leavesScreens(`src/components/${name}.tsx`)).toBe(false);
      }),
    );
  });
});
