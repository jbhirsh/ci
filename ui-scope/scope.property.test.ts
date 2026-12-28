import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { leavesScreens, touchesUi } from './scope.ts';

const segment = fc.stringMatching(/^[a-zA-Z0-9_-]{1,8}$/);
const path = fc.array(segment, { minLength: 1, maxLength: 4 }).map((s) => s.join('/'));

describe('touchesUi, for any paths', () => {
  it('never throws', async () => {
    await fc.assert(fc.property(fc.array(fc.string()), (files) => typeof touchesUi(files) === 'boolean'));
  });

  it('is true once any one path is under src/ and is no test or document', async () => {
    await fc.assert(
      fc.property(fc.array(path), segment, fc.array(path), (before, name, after) => {
        const ui = `src/components/${name}.tsx`;
        expect(touchesUi([...before, ui, ...after])).toBe(true);
      }),
    );
  });

  it('is the same whatever the order of the paths', async () => {
    await fc.assert(
      fc.property(fc.array(path), (files) => {
        expect(touchesUi(files)).toBe(touchesUi([...files].reverse()));
      }),
    );
  });

  it('leaves the screens alone only for every path of a list that does', async () => {
    await fc.assert(
      fc.property(fc.array(path, { minLength: 1 }), (files) => {
        expect(touchesUi(files)).toBe(!files.every((f) => leavesScreens(f)));
      }),
    );
  });
});
