import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { added, exceptionsIn } from './exceptions.ts';

const piece = fc.constantFrom(
  '// slow-test:',
  'it',
  '.each',
  '(',
  ')',
  "'",
  '"',
  '`',
  '//',
  '/*',
  '\n',
  ' ',
  'why',
  '\\',
);
const exception = fc.record({ name: fc.constantFrom('a', 'b'), reason: fc.constantFrom('r', 's') });

describe('exceptionsIn', () => {
  it('never throws, and each one it finds has a reason', async () => {
    await fc.assert(
      fc.property(fc.array(piece, { maxLength: 40 }), (pieces) => {
        expect(exceptionsIn(pieces.join('')).filter((e) => e.reason === '')).toEqual([]);
      }),
    );
  });
});

describe('added', () => {
  it('counts what is new, whatever the order', async () => {
    await fc.assert(
      fc.property(fc.array(exception), fc.array(exception), (base, head) => {
        expect(added(base, [...base, ...head])).toHaveLength(head.length);
        expect(added([...head, ...base], head)).toEqual([]);
      }),
    );
  });
});
