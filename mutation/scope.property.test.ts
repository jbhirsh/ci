import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { imported, subjects } from './scope.ts';

describe('subjects', () => {
  it('names only files that exist, each a test-free source with a subject extension', async () => {
    const segment = fc.stringMatching(/^[\w.-]{1,8}$/);
    const file = fc
      .tuple(
        fc.array(fc.oneof(segment, fc.constant('__tests__')), { maxLength: 3 }),
        segment,
        fc.constantFrom('.ts', '.tsx', '.mjs', '.js', '.test.ts', '.test.mjs', '.test.tsx', '.test.test.ts', ''),
      )
      .map(([dirs, name, extension]) => [...dirs, name + extension].join('/'));
    await fc.assert(
      fc.property(file, fc.uniqueArray(file), (changed, present) => {
        const exists = (f: string) => present.includes(f);
        const found = subjects(changed, exists);
        if (!/\.test\.[cm]?[jt]sx?$/.test(changed)) {
          expect(found).toEqual([changed]);
          return;
        }
        for (const subject of found) {
          expect(exists(subject)).toBe(true);
          expect(subject).toMatch(/\.(ts|tsx|mjs)$/);
          expect(subject).not.toMatch(/\.test\.[cm]?[jt]sx?$/);
        }
      }),
    );
  });
});

describe('imported', () => {
  it('names only existing files, none a test, each once, for any text', async () => {
    const specifier = fc.stringMatching(/^\.{1,2}\/[\w./-]{0,12}$/);
    const load = fc
      .tuple(fc.constantFrom('from ', 'import ', 'import(', 'require(', 'import type x from ', ''), specifier)
      .map(([how, to]) => `${how}'${to}'`);
    const text = fc.array(fc.oneof(load, fc.string()), { maxLength: 8 }).map((l) => l.join('\n'));
    await fc.assert(
      fc.property(text, fc.func(fc.boolean()), (source, answer) => {
        // `find` passes an index and the list too, which the generated function would read.
        const exists = (f: string) => answer(f);
        const found = imported('src/__tests__/a.test.ts', source, exists);
        expect(new Set(found).size).toBe(found.length);
        for (const file of found) {
          expect(exists(file)).toBe(true);
          expect(file).not.toMatch(/\.test\.[cm]?[jt]sx?$/);
        }
      }),
    );
  });
});
