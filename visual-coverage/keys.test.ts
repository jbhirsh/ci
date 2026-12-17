import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { keyOf, openKey, openOf, routeOf } from './keys.ts';

describe('keyOf', () => {
  it('is the route, then each open pop-up, outermost first', () => {
    expect(keyOf('/rules/:slug')).toBe('/rules/:slug');
    expect(
      keyOf('/rules/:slug', [
        { role: 'Dialog', name: 'Kingdom  cards ' },
        { role: 'menu', name: 'View' },
      ]),
    ).toBe('/rules/:slug › dialog:Kingdom cards › menu:View');
  });

  it('folds spacing so the same screen has one key', () => {
    expect(openKey({ role: ' dialog ', name: 'A\n  B' })).toBe('dialog:A B');
  });

  it('reads a key back', () => {
    const k = keyOf('/x', [{ role: 'dialog', name: 'Add: new' }]);
    expect(routeOf(k)).toBe('/x');
    expect(openOf(k)).toEqual([{ role: 'dialog', name: 'Add: new' }]);
    expect(openOf('/x')).toEqual([]);
  });

  it('never throws, and reads back what it wrote', () => {
    const word = fc
      .stringMatching(/^[A-Za-z0-9][A-Za-z0-9 :.-]{0,14}[A-Za-z0-9]$/)
      .filter((s) => !s.includes('  ') && !s.includes(' › '));
    fc.assert(
      fc.property(
        fc.array(fc.record({ role: fc.constantFrom('dialog', 'menu'), name: word }), {
          maxLength: 3,
        }),
        (open) => {
          const back = openOf(keyOf('/r', open));
          expect(back).toEqual(open);
        },
      ),
    );
  });
});
