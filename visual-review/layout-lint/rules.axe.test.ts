// axe-core findings become lint findings (ci#317), one per element. They fail builds; on mocks only
// in feature regions, as the rest is main's.
import { describe, expect, it } from 'vitest';
import { checksOf, axeFindings, lint } from './rules.ts';
import type { AxeHit, Screen } from './types.ts';

const hit = (x: number, over: Partial<AxeHit> = {}): AxeHit => ({
  rule: 'image-alt',
  wcag: ['1.1.1'],
  help: 'Images must have alternative text',
  target: `img.a${x}`,
  box: { x, y: 10, w: 20, h: 20 },
  ...over,
});
const screen = (over: Partial<Screen> = {}): Screen => ({
  width: 402,
  height: 800,
  items: [{ id: 'first', label: 'first', kind: 'text', box: { x: 0, y: 0, w: 10, h: 10 } }],
  ...over,
});

describe('axeFindings', () => {
  it('says nothing for a page axe found nothing on, or one it never scanned', () => {
    expect(axeFindings(screen(), 'build')).toEqual([]);
    expect(axeFindings(screen({ axe: [] }), 'build')).toEqual([]);
  });

  it('fails each element on a build, naming the rule, its criterion and where it is', () => {
    const [a, b] = axeFindings(screen({ axe: [hit(0), hit(100, { wcag: [], rule: 'region' })] }), 'build');
    expect(a).toMatchObject({
      rule: 'axe',
      severity: 'fix',
      item: 'first',
      title: 'Images must have alternative text (WCAG 1.1.1)',
      measured: 'image-alt on img.a0',
      at: { x: 0, y: 10, w: 20, h: 20 },
    });
    expect(b.title).toBe('Images must have alternative text (best practice)');
    expect(b.measured).toBe('region on img.a100');
  });

  it("holds a mock to the feature regions only: main's own findings are warnings that say so", () => {
    const features = [{ name: 'sheet', box: { x: 0, y: 0, w: 50, h: 50 } }];
    const [inside, outside] = axeFindings(screen({ features, axe: [hit(0), hit(100)] }), 'mock');
    expect(inside.severity).toBe('fix');
    expect(outside.severity).toBe('warning');
    expect(outside.title).toBe("Images must have alternative text (WCAG 1.1.1), main's own, outside the feature");
  });

  it('names the element axe found on a page with nothing measured', () => {
    expect(axeFindings(screen({ items: [], axe: [hit(0)] }), 'build')[0].item).toBe('img.a0');
  });

  it('holds a whole mock when it marks no feature, and a whole build whatever it marks', () => {
    expect(axeFindings(screen({ axe: [hit(100)] }), 'mock')[0].severity).toBe('fix');
    const features = [{ name: 'sheet', box: { x: 0, y: 0, w: 50, h: 50 } }];
    expect(axeFindings(screen({ features, axe: [hit(100)] }), 'build')[0].severity).toBe('fix');
  });

  it('is part of lint, on the side it ran for', () => {
    const s = screen({ axe: [hit(0)] });
    expect(lint(s).filter((f) => f.rule === 'axe')).toHaveLength(1);
    expect(lint(s, undefined, 'mock').filter((f) => f.rule === 'axe')[0].side).toBe('mock');
  });
});

describe('the Accessibility check', () => {
  it('counts as one check once the page was scanned, none before', () => {
    const n = (s: Screen) => checksOf(s).find((c) => c.label === 'Accessibility')?.n;
    expect(n(screen())).toBe(0);
    expect(n(screen({ axe: [] }))).toBe(1);
  });
});
