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
        open: [{ role: 'dialog', name: 'Add a  game' }, { name: '' }],
        width: 402,
        parts: [{ name: 'toolbar', x: 0, y: 1, w: 2, h: 3 }],
        pngs: ['a.png', 'b.png'],
      }),
    );
    expect(facts.get('b.png')).toEqual({
      path: '/poll',
      popups: ['Add a game'],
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
    expect(facts.get('a.png')).toEqual({ path: undefined, popups: [], width: undefined, parts: [] });
  });
});
