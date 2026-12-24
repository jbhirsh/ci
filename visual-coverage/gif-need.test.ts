import { describe, expect, it, vi } from 'vitest';
import { gifVerdict, isComment, motionAdded, motionTokens } from './gif-need.ts';
import type { GifFacts } from './gif-need.ts';

const base: GifFacts = {
  newKeys: [],
  added: {},
  scenarios: [],
  opened: {},
  markers: [],
  waiver: { state: 'absent' },
};

describe('motionTokens, what moves', () => {
  it.each([
    ['<div className="transition-transform duration-200">'],
    ['<div className="transition duration-150">'],
    ['<div className="sm:transition-opacity">'],
    ['<div className="animate-spin">'],
    ['<div className="md:hover:transition-all">'],
    ['<div className="data-[open]:animate-in">'],
    ['<div className="transition-[height,opacity]">'],
    ['@keyframes fade {'],
    ['onPointerMove={move}'],
    ['onTouchMove={slide}'],
    ['onDragEnd={drop}'],
    ['const s = useSwipeDown();'],
    ['const d = useDrag();'],
  ])('moves: %s', (line) => expect(motionTokens(line).length).toBeGreaterThan(0));

  it.each([
    ['<div className="transition-colors hover:bg-gold">'],
    ['<div className="animate-none">'],
    ['<div className="transition-none">'],
    ['<div className="p-4 text-[13px]">'],
    ['const duration = 3;'],
    ['<div data-swipe-box>'],
    ['// a swipe down slides it, with a transition-transform'],
    [' * the drag (onPointerMove) turns the page'],
    ['/* animate-spin */'],
    ['{/* transition-all */}'],
    ['<!-- animate-pulse -->'],
    ['<div className="p-4"> {/* animate-spin */}'],
    ['const swipe = 1;'],
  ])('does not move: %s', (line) => expect(motionTokens(line)).toEqual([]));
});

describe('motionTokens', () => {
  // The patterns are built when the module loads. Another suite may load it inside a test, and
  // Stryker then runs only the tests that did. So this one loads it afresh and checks them.
  it('reads the same when the module loads inside the test', async () => {
    vi.resetModules();
    const fresh = await import('./gif-need.ts');
    const moving = [
      'transition',
      'transition-all',
      'transition-[transform]',
      'transition-[color,transform]',
      'transition-[transform,color]',
      'animate-spin',
      'animate-nonesuch',
    ];
    expect(fresh.motionTokens(`<i className="${moving.join(' ')}">`)).toEqual(moving);
    const still = [
      'mytransition',
      'transitions',
      'my-transition-all',
      'transition-allow',
      'my-transition-[opacity]',
      'transition-[opacity]-x',
      'transition-colors',
      'animate-none',
      'my-animate-spin',
    ];
    expect(fresh.motionTokens(`<i className="${still.join(' ')}">`)).toEqual([]);
    const handlers = 'onPointerMove onTouchMove onDragEnd useDrag useSwipeDown';
    expect(fresh.motionTokens(handlers)).toEqual(handlers.split(' '));
    expect(fresh.motionTokens('@keyframes fade {')).toEqual(['@keyframes']);
    expect(fresh.motionTokens('@keyframesX xonDragEnd useDragging')).toEqual([]);
  });

  it('reads a class by its whole name', () => {
    const moving = 'transition-[transform] transition-[color,transform] transition-[transform,color] animate-nonesuch';
    expect(motionTokens(`<i className="${moving}">`)).toEqual(moving.split(' '));
    const still = [
      'mytransition',
      'transitions',
      'my-transition-all',
      'transition-allow',
      'my-transition-[opacity]',
      'transition-[opacity]-x',
      'my-animate-spin',
    ];
    expect(motionTokens(`<i className="${still.join(' ')}">`)).toEqual([]);
  });

  it('names a handler in full', () => {
    expect(motionTokens('onDragEnd={a} useSwipeDown(b)')).toEqual(['onDragEnd', 'useSwipeDown']);
  });

  it('lists each motion of a line, once per use', () => {
    expect(motionTokens('<i className="transition-transform animate-spin hover:transition-opacity">')).toEqual([
      'transition-transform',
      'animate-spin',
      'transition-opacity',
    ]);
    expect(motionTokens('onPointerMove={a} onPointerMove={b}')).toEqual(['onPointerMove', 'onPointerMove']);
    expect(motionTokens('@keyframes fade {')).toEqual(['@keyframes']);
  });
});

describe('isComment', () => {
  it.each([['// x'], ['  // x'], ['/* x'], [' * x'], ['{/* x */}'], ['<!-- x -->']])('is: %s', (line) =>
    expect(isComment(line)).toBe(true),
  );
  it.each([['const x = 1; // y'], ['a * b'], ['<a href="//x">'], ['']])('is not: %s', (line) =>
    expect(isComment(line)).toBe(false),
  );
});

describe('motionAdded', () => {
  it('reads only src, never a test', () => {
    expect(
      motionAdded({
        'src/A.tsx': ['className="animate-spin"'],
        'src/A.test.tsx': ['animate-spin'],
        'src/__tests__/b.ts': ['animate-spin'],
        'scripts/x.ts': ['animate-spin'],
        'src/B.tsx': ['p-4'],
      }),
    ).toEqual(['src/A.tsx']);
  });

  it('counts only motion the file has more of than before', () => {
    const moved = { 'src/A.tsx': ['<i className="transition-transform duration-200 p-4">'] };
    const before = { 'src/A.tsx': ['<i className="p-4 transition-transform">'] };
    expect(motionAdded(moved, before)).toEqual([]);
    expect(motionAdded(moved, {})).toEqual(['src/A.tsx']);
    expect(motionAdded(moved, { 'src/B.tsx': before['src/A.tsx'] })).toEqual(['src/A.tsx']);
    // a second use of the same transition is added motion
    expect(
      motionAdded(
        { 'src/A.tsx': ['transition-transform', 'transition-transform'] },
        { 'src/A.tsx': ['transition-transform'] },
      ),
    ).toEqual(['src/A.tsx']);
    // a different one in its place is too
    expect(motionAdded({ 'src/A.tsx': ['transition-opacity'] }, { 'src/A.tsx': ['transition-transform'] })).toEqual([
      'src/A.tsx',
    ]);
  });

  it('counts a file with no lines removed as having had none', () => {
    expect(motionAdded({ 'src/A.tsx': ['animate-spin'] }, {})).toEqual(['src/A.tsx']);
    expect(gifVerdict({ ...base, newKeys: ['/x'], scenarios: ['add'], markers: ['add'] }).missing).toContain(
      'no GIF scenario opens /x',
    );
  });

  it('reads no comment as motion', () => {
    expect(motionAdded({ 'src/A.tsx': ['// a transition-transform slides it'] })).toEqual([]);
  });
});

describe('gifVerdict', () => {
  it('needs nothing for a PR that adds nothing', () => {
    expect(gifVerdict(base)).toEqual({ needs: [], missing: [] });
  });

  it('wants a scenario, its marker, and one that opens a new key', () => {
    const v = gifVerdict({ ...base, newKeys: ['/x › dialog:Add'] });
    expect(v.needs).toEqual(['new: /x › dialog:Add']);
    expect(v.missing).toEqual([
      'the PR adds or changes no GIF scenario',
      'no GIF scenario opens /x › dialog:Add',
      'or add the box "- [ ] **You:** No GIF needed: <reason>" for the owner to tick',
    ]);
  });

  it('is met by a scenario that opened the key, or something inside it, with its marker', () => {
    const ok = gifVerdict({
      ...base,
      newKeys: ['/x › dialog:Add'],
      scenarios: ['add'],
      opened: { add: ['/x › dialog:Add › menu:More'] },
      markers: ['add'],
    });
    expect(ok.missing).toEqual([]);
  });

  it('wants the marker of each scenario', () => {
    const v = gifVerdict({
      ...base,
      added: { 'src/A.tsx': ['animate-spin'] },
      scenarios: ['spin'],
      waiver: { state: 'open', reason: '' },
    });
    expect(v.missing).toEqual(['no pr-gif:spin marker in the description']);
  });

  it('is cleared by a ticked box with a reason, never one without', () => {
    const f = { ...base, added: { 'src/A.tsx': ['animate-spin'] } };
    expect(
      gifVerdict({ ...f, waiver: { state: 'ticked', reason: 'a spinner that was already there' } }).missing,
    ).toEqual([]);
    expect(gifVerdict({ ...f, waiver: { state: 'ticked', reason: ' ' } }).missing).toEqual([
      '"No GIF needed" is ticked with no reason',
    ]);
    expect(gifVerdict({ ...f, waiver: { state: 'open', reason: 'x' } }).missing).toEqual([
      'the PR adds or changes no GIF scenario',
    ]);
  });
});

describe('motionTokens, the edges', () => {
  it.each([
    ['<div className="[&>*]:animate-spin">'],
    ['<div className="group-[.open]:transition-all">'],
    ['<div className="sm:md:!transition-opacity">'],
    ['<div className="!animate-spin">'],
  ])('moves: %s', (line) => expect(motionTokens(line).length).toBeGreaterThan(0));

  it('does not take a mark after a name for its prefix', () => {
    expect(motionTokens('<div className="transition!">')).toEqual([]);
  });
});

describe('motionAdded, the edges', () => {
  it.each([
    ['src/a.tests.tsx', true],
    ['src/a.test.tsx.snap', true],
    ['src/a.test.ts', false],
    ['src/a.spec.mts', false],
    ['src/a.test.cjs', false],
    ['src/a.spec.jsx', false],
  ])('%s', (file, counts) => {
    expect(motionAdded({ [file]: ['animate-spin'] })).toEqual(counts ? [file] : []);
  });

  it('counts a file when only one of its lines moves', () => {
    expect(motionAdded({ 'src/A.tsx': ['p-4', 'animate-spin', 'm-2'] })).toEqual(['src/A.tsx']);
  });
});

describe('gifVerdict, what a recording opened', () => {
  const facts = (opened: Record<string, string[]>) => ({
    ...base,
    newKeys: ['/x › dialog:Add'],
    scenarios: ['add'],
    markers: ['add'],
    opened,
    waiver: { state: 'ticked' as const, reason: '' },
  });
  it('looks past the owner’s mark, and keeps her screens apart from a visitor’s', () => {
    const wanted = { ...facts({}), newKeys: ['/x › dialog:Add › as:owner'] };
    const verdict = (key: string) =>
      gifVerdict({ ...wanted, opened: { add: [key] }, waiver: { state: 'absent' } }).missing;
    expect(verdict('/x › dialog:Add › dialog:More › as:owner')).toEqual([]);
    expect(verdict('/x › dialog:Add › as:owner')).toEqual([]);
    expect(verdict('/x › dialog:Add')).not.toEqual([]);
    expect(verdict('/x › dialog:Other › as:owner')).not.toEqual([]);
    expect(missing({ add: ['/x › dialog:Add › as:owner'] })).not.toEqual([]);
  });
  const missing = (opened: Record<string, string[]>) =>
    gifVerdict({ ...facts(opened), waiver: { state: 'absent' } }).missing;

  it('is met by the key itself, or by something inside it', () => {
    expect(missing({ add: ['/x › dialog:Add'] })).toEqual([]);
    expect(missing({ add: ['/x › dialog:Add › menu:More'] })).toEqual([]);
  });

  it('is not met by a key that only starts with it, or by another scenario', () => {
    expect(missing({ add: ['/x › dialog:Added'] })[0]).toBe('no GIF scenario opens /x › dialog:Add');
    expect(missing({ other: ['/x › dialog:Add'] })[0]).toBe('no GIF scenario opens /x › dialog:Add');
  });
});
