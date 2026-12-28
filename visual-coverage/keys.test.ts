import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { AS_OWNER, keyOf, shotName } from './keys.ts';

describe('keyOf', () => {
  it('marks an owner’s screen as hers', () => {
    expect(AS_OWNER).toEqual({ role: 'as', name: 'owner' });
  });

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
    expect(keyOf('/x', [{ role: ' dialog ', name: 'A\n  B' }])).toBe('/x › dialog:A B');
  });

  it('never throws, and names each pop-up in order', async () => {
    const word = fc
      .stringMatching(/^[A-Za-z0-9][A-Za-z0-9 :.-]{0,14}[A-Za-z0-9]$/)
      .filter((s) => !s.includes('  ') && !s.includes(' › '));
    await fc.assert(
      fc.property(
        fc.array(fc.record({ role: fc.constantFrom('dialog', 'menu'), name: word }), {
          maxLength: 3,
        }),
        (open) => {
          const key = keyOf('/r', open);
          expect(key.split(' › ')).toEqual(['/r', ...open.map((o) => `${o.role}:${o.name}`)]);
        },
      ),
    );
  });
});

describe('shotName', () => {
  it('has no address in it, and a name for the home page', () => {
    expect(shotName('/rules/:param › dialog:Kingdom cards', 'dark')).toBe(
      'route-rules-param-dialog-kingdom-cards-dark',
    );
    expect(shotName('/', 'light')).toBe('route-home-light');
    expect(shotName('//a//', 'x')).toBe('route-a-x');
    expect(shotName('A-b', 'x')).toBe('route-a-b-x');
  });
});

describe('the owner’s mark', () => {
  it('ends a key, and its shot’s name', () => {
    expect(keyOf('/', [AS_OWNER])).toBe('/ › as:owner');
    expect(shotName(keyOf('/', [AS_OWNER]), 'dark')).toBe('route-as-owner-dark');
  });
});
