import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { shotFacts } from './shots.ts';

const tree = (...lines: unknown[]) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'facts-'));
  mkdirSync(path.join(dir, 'visual-shots/coverage'), { recursive: true });
  writeFileSync(
    path.join(dir, 'visual-shots/coverage/shots-0.jsonl'),
    lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n'),
  );
  return dir;
};

describe('shotFacts', () => {
  it("reads each shot's path, pop-ups, width and parts", () => {
    const facts = shotFacts(
      tree({
        path: '/poll',
        open: [
          { role: 'page', name: 'card-deck/golf' },
          { role: 'step', name: 'Start' },
          { role: 'tab', name: 'Rules' },
          { role: 'region', name: 'Calculator' },
          { role: 'dialog', name: 'Add a  game' },
          // The owner's mark opens nothing (visual-coverage/keys.ts).
          { role: 'as', name: 'owner' },
          { name: '' },
          null,
        ],
        width: 402,
        parts: [{ name: 'toolbar', x: 0, y: 1, w: 2, h: 3 }],
        pngs: ['a.png', 'b.png'],
      }),
    );
    expect(facts.get('b.png')).toEqual({
      path: '/poll',
      popups: ['Add a game'],
      opened: ['card-deck/golf', 'Start', 'Rules', 'Calculator', 'Add a game', 'owner'],
      width: 402,
      parts: [{ name: 'toolbar', x: 0, y: 1, w: 2, h: 3 }],
    });
  });

  it('leaves out whatever is not the shape it expects', () => {
    const facts = shotFacts(
      tree(
        'not json',
        'null',
        { pngs: 'x' },
        {
          path: 7,
          open: 'x',
          width: -1,
          parts: [null, { name: 'a' }, { name: '', x: 1, y: 1, w: 1, h: 1 }, { name: 'n', x: 1, y: 1, w: 1, h: 'z' }],
          pngs: [3, 'a.png'],
        },
      ),
    );
    expect([...facts.keys()]).toEqual(['a.png']);
    expect(facts.get('a.png')).toEqual({ path: undefined, popups: [], opened: [], width: undefined, parts: [] });
  });

  it('holds names to one line of sixty, paths to two hundred, and parts to eighty', () => {
    const part = { x: 0, y: 0, w: 1, h: 1 };
    const facts = shotFacts(
      tree({
        path: '/'.padEnd(300, 'p'),
        open: [{ name: ' a \n  b ' }, { name: 'n'.repeat(70) }, null, { name: 5 }],
        parts: Array.from({ length: 81 }, () => ({ ...part, name: 'p' })),
        pngs: ['a.png'],
      }),
    ).get('a.png');
    expect(facts?.path).toHaveLength(200);
    expect(facts?.popups).toEqual(['a b', 'n'.repeat(60)]);
    expect(facts?.parts).toHaveLength(80);
  });

  it('takes no number that is missing, negative, infinite or not one', () => {
    const good = { name: 'n', x: 1, y: 1, w: 1, h: 1 };
    const bad = (['x', 'y', 'w', 'h'] as const).flatMap((k) => [
      { ...good, [k]: undefined },
      { ...good, [k]: -1 },
      { ...good, [k]: '1' },
    ]);
    const huge = '{"pngs":["b.png"],"width":1e999,"parts":[{"name":"n","x":1e999,"y":1,"w":1,"h":1}]}';
    const facts = shotFacts(tree({ parts: [...bad, good], pngs: ['a.png'] }, huge, { parts: 'abc', pngs: ['c.png'] }));
    expect(facts.get('a.png')?.parts).toEqual([good]);
    expect(facts.get('b.png')).toEqual({ path: undefined, popups: [], opened: [], width: undefined, parts: [] });
    expect(facts.get('c.png')?.parts).toEqual([]);
  });

  /** A tree whose first file names a.png `/first`, and how to reach its other files. */
  const named = () => {
    const dir = tree({ path: '/first', pngs: ['a.png'] });
    return { dir, at: (name: string) => path.join(dir, 'visual-shots/coverage', name) };
  };

  it('reads files in name order, the last word on a picture winning, and skips a folder', () => {
    const { dir, at } = named();
    writeFileSync(at('shots-1.jsonl'), JSON.stringify({ path: '/second', pngs: ['a.png'] }));
    mkdirSync(at('shots-2.jsonl'));
    writeFileSync(at('shots-3.jsonl'), JSON.stringify({ path: '/third', pngs: ['b.png'] }));
    const facts = shotFacts(dir);
    expect(facts.get('a.png')?.path).toBe('/second');
    expect(facts.get('b.png')?.path).toBe('/third');
  });

  it('reads a file of 20 MB', () => {
    const { dir, at } = named();
    const line = JSON.stringify({ path: '/big', pngs: ['b.png'] });
    writeFileSync(at('shots-3.jsonl'), Buffer.alloc(20_000_000, ' ').fill(line, 0, line.length));
    expect(shotFacts(dir).get('b.png')?.path).toBe('/big');
  });

  it('skips a file one byte over 20 MB', () => {
    const { dir, at } = named();
    const line = JSON.stringify({ path: '/bigger', pngs: ['c.png'] });
    writeFileSync(at('shots-4.jsonl'), Buffer.alloc(20_000_001, ' ').fill(line, 0, line.length));
    expect(shotFacts(dir).has('c.png')).toBe(false);
  });
});
