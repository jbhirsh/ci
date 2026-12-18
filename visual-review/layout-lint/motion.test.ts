// The motion length rule: for each case a passing screen and a failing one, on measured hits.
import { describe, expect, it } from 'vitest';
import { lint } from './rules.ts';
import { MOTION_MAX_MS, MOTION_MIN_MS, motionLengths } from './motion.ts';
import type { MotionHit, Screen } from './types.ts';

const hit = (ms: number, what = 'transition of opacity', target = 'button "Save"'): MotionHit => ({
  target,
  what,
  ms,
  box: { x: 1, y: 2, w: 30, h: 40 },
});
const screen = (motion?: MotionHit[]): Screen => ({
  width: 402,
  height: 800,
  items: [],
  ...(motion ? { motion } : {}),
});

describe('motionLengths', () => {
  it('says nothing for a screen with no motion read', () => {
    expect(motionLengths(screen())).toEqual([]);
    expect(motionLengths(screen([]))).toEqual([]);
  });

  it('passes the ends of the range and the middle', () => {
    expect(motionLengths(screen([hit(MOTION_MIN_MS), hit(200), hit(MOTION_MAX_MS)]))).toEqual([]);
  });

  it('warns on a flicker and a wait, naming the length and the element', () => {
    const found = motionLengths(screen([hit(MOTION_MIN_MS - 1), hit(MOTION_MAX_MS + 1)]));
    expect(found.map((f) => f.title)).toEqual([
      'transition of opacity runs 149ms on button "Save"',
      'transition of opacity runs 251ms on button "Save"',
    ]);
    expect(found.every((f) => f.rule === 'motion' && f.severity === 'warning')).toBe(true);
    expect(found[0].item).toBe('button "Save"');
    expect(found[0].at).toEqual({ x: 1, y: 2, w: 30, h: 40 });
    expect(found[0].measured).toBe('149ms (between 150 and 250 reads as smooth)');
  });

  it('groups one kind and length into a single warning that counts the rest', () => {
    const found = motionLengths(
      screen([hit(300), hit(300, undefined, 'a "Rules"'), hit(300, undefined, 'a "Play"')]),
    );
    expect(found).toHaveLength(1);
    expect(found[0].title).toBe('transition of opacity runs 300ms on button "Save" and 2 more');
  });

  it('keeps a different property or a different length apart', () => {
    expect(motionLengths(screen([hit(300), hit(300, 'animation spin'), hit(400)]))).toHaveLength(3);
  });

  it('is part of lint, and never fails it', () => {
    const found = lint(screen([hit(500)])).filter((f) => f.rule === 'motion');
    expect(found).toHaveLength(1);
    expect(found[0].severity).toBe('warning');
  });
});
