import { describe, expect, it } from 'vitest';
import { boxProblems, fold, withBox } from './box.ts';

const a = { name: 'reads', reason: 'starts git' };
const b = { name: 'draws <x> `y`', reason: 'a <!-- browser' };
const tick = (body: string) => body.replace('[ ]', '[x]');

describe('fold', () => {
  it('lists each test, with nothing that could break out of the fold', () => {
    expect(fold([a, b])).toEqual([
      '<details><summary>2 new slow tests</summary>',
      '',
      '- `reads`: starts git',
      '- `draws x y`: a !-- browser',
      '',
      '</details>',
    ]);
    expect(fold([a])[0]).toBe('<details><summary>1 new slow test</summary>');
  });
});

describe('a title over two lines', () => {
  it('still matches its own list', () => {
    const two = [{ name: 'a\n  b', reason: 'r' }];
    const body = tick(withBox('## Checklist', two));
    expect(boxProblems(body, two)).toEqual([]);
  });
});

describe('withBox', () => {
  it('adds the box, and takes it out when nothing is excused', () => {
    const body = withBox('## Checklist\n\n- [x] done', [a]);
    expect(body).toContain('- [ ] **You:** Slow tests approved\n\n  <details>');
    expect(withBox(body, [])).toBe('## Checklist\n\n- [x] done');
    expect(withBox('## Checklist\n\n- [x] done', [])).toBe('## Checklist\n\n- [x] done');
  });
});

describe('boxProblems', () => {
  const body = withBox('## Checklist', [a]);

  it('has none with nothing excused', () => {
    expect(boxProblems('', [])).toEqual([]);
  });

  it('needs the box, its list and the tick', () => {
    expect(boxProblems('', [a])[0]).toMatch(/needs the owner's/);
    expect(boxProblems(body, [a])[0]).toMatch(/hasn't ticked/);
    expect(boxProblems(tick(body), [a, b])[0]).toMatch(/aren't the ones/);
    expect(boxProblems(tick(body), [a])).toEqual([]);
  });
});
