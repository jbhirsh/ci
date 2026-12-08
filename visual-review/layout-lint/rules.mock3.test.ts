import { describe, expect, it } from 'vitest';
import { matchesMock } from './rules.ts';
import type { Item, Screen } from './types.ts';

const item = (id: string, over: Partial<Item> = {}): Item => ({
  id,
  label: id,
  kind: 'text',
  box: { x: 10, y: 10, w: 100, h: 20 },
  ...over,
});
const scr = (...items: Item[]): Screen => ({ width: 402, height: 300, items });
const drift = (mock: Screen, build: Screen) => matchesMock(mock, build, true);
const at = (x: number, y: number, w = 100, h = 20) => ({ box: { x, y, w, h } });

describe('matchesMock: what is missing or extra', () => {
  it('says nothing unless asked', () => {
    expect(matchesMock(scr(item('Hello')), scr())).toEqual([]);
  });
  it('names a thing only the mock has, and one only the build has', () => {
    const [m] = drift(scr(item('Hello', at(5, 7))), scr());
    expect(m.title).toBe('Hello is in the mock but missing from the build');
    expect(m.measured).toBe(
      'the mock has 1, the build 0; the first missing one is at 5,7 in the mock',
    );
    expect(m.drift).toBe('missing');
    expect(m.name).toBe('Hello');
    expect(m.item).toBe('Hello');
    expect(m.other).toBe('Hello');
    expect(m.rule).toBe('matches-mock');
    const [e] = drift(scr(), scr(item('Hello', at(5, 7))));
    expect(e.title).toBe('Hello is in the build but not in the mock');
    expect(e.measured).toBe('the build has 1, the mock 0; the first extra one is at 5,7');
    expect(e.drift).toBe('extra');
    expect(e.name).toBe('Hello');
    expect(e.other).toBeUndefined();
    expect(drift(scr(item('Hello')), scr(item('Hello', { ...at(10, 10) })))).toEqual([]);
  });
  it('counts by label, ignoring case, and says how many are missing or extra', () => {
    const three = [item('Hello', at(0, 0)), item('hello', at(0, 30)), item('HELLO', at(0, 60))];
    const [m] = drift(scr(...three), scr(item('Hello', at(0, 0))));
    expect(m.title).toBe('2 of 3 Hello in the mock are missing from the build');
    expect(m.measured).toBe(
      'the mock has 3, the build 1; the first missing one is at 0,30 in the mock',
    );
    expect(m.name).toBe('2 of 3 Hello');
    expect(m.item).toBe('hello');
    const [e] = drift(scr(item('Hello', at(0, 0))), scr(...three));
    expect(e.title).toBe('2 more Hello in the build than in the mock');
    expect(e.measured).toBe('the build has 3, the mock 1; the first extra one is at 0,30');
    expect(e.name).toBe('2 more Hello');
    expect(e.item).toBe('hello');
    expect(
      drift(scr(...three), scr(...three.map((i) => ({ ...i, id: i.id + 'b', key: undefined })))),
    ).toEqual([]);
  });
  it('counts by the key of an item the author named, without its number', () => {
    const named = (id: string, key: string, y: number) =>
      item(id, { explicit: true, key, label: 'x', ...at(0, y) });
    const [m] = drift(
      scr(named('a', 'chip#1', 0), named('b', 'chip#2', 30)),
      scr(named('c', 'chip#1', 0)),
    );
    expect(m.title).toBe('chip is in the mock but missing from the build');
    expect(m.name).toBe('chip');
    const [e] = drift(scr(), scr(named('a', 'chip#1', 0)));
    expect(e.title).toBe('chip is in the build but not in the mock');
    // two different names do not count as one
    expect(drift(scr(named('a', 'one#1', 0)), scr(named('b', 'two#1', 0)))).toHaveLength(2);
  });
  it('leaves out what has its pair, a box, and a wrapper known only by its tag', () => {
    const k = (id: string, over: Partial<Item> = {}) =>
      item(id, { key: 'k:"X"', label: 'X', ...over });
    expect(drift(scr(k('m')), scr(k('b')))).toEqual([]);
    expect(drift(scr(item('Hello', { kind: 'box' })), scr())).toEqual([]);
    expect(drift(scr(item('Hello', { kind: 'box', explicit: true })), scr())).toHaveLength(1);
    expect(drift(scr(item('the inline-flex')), scr())).toEqual([]);
    expect(drift(scr(item('a box with 2 things')), scr())).toEqual([]);
    expect(drift(scr(item('the x', { explicit: true })), scr())).toHaveLength(1);
    expect(drift(scr(item('the picture', { kind: 'image' })), scr())).toHaveLength(1);
    expect(drift(scr(item('thermal')), scr())).toHaveLength(1);
    expect(drift(scr(item('abox')), scr())).toHaveLength(1);
  });
  it('leaves out what sits in a piece that has its pair, unless that is a component', () => {
    const k = (id: string, over: Partial<Item> = {}) =>
      item(id, { key: 'k:"Chip"', label: 'Chip', kind: 'control', ...at(0, 0, 100, 40), ...over });
    const word = (id: string) => item(id, { label: 'inner words', ...at(10, 10, 50, 20) });
    expect(drift(scr(k('m')), scr(k('b'), word('w')))).toEqual([]);
    expect(drift(scr(k('m'), word('w')), scr(k('b')))).toEqual([]);
    const comp = (id: string) => k(id, { key: 'the component:"Chip"' });
    expect(drift(scr(comp('m')), scr(comp('b'), word('w'))).map((f) => f.title)).toEqual([
      'inner words is in the build but not in the mock',
    ]);
    // one not smaller than the piece is no part of it
    expect(
      drift(scr(k('m')), scr(k('b'), item('same', { ...at(0, 0, 100, 40) }))).map((f) => f.title),
    ).toEqual(['same is in the build but not in the mock']);
    expect(
      drift(scr(k('m')), scr(k('b'), item('wide', { ...at(0, 0, 101, 40) }))).map((f) => f.title),
    ).toEqual(['wide is in the build but not in the mock']);
    expect(
      drift(scr(k('m')), scr(k('b'), item('inner2', { ...at(0, 0, 100, 39) }))).map((f) => f.title),
    ).toEqual(['inner2 is in the build but not in the mock']);
    expect(
      drift(scr(k('m')), scr(k('b'), item('inner3', { ...at(0, 0, 100, 38) }))).map((f) => f.title),
    ).toEqual([]);
    expect(
      drift(scr(k('m')), scr(k('b'), item('inner4', { ...at(0, 0, 99, 40) }))).map((f) => f.title),
    ).toEqual(['inner4 is in the build but not in the mock']);
    expect(
      drift(scr(k('m')), scr(k('b'), item('inner5', { ...at(0, 0, 98, 40) }))).map((f) => f.title),
    ).toEqual([]);
    expect(
      drift(scr(k('m')), scr(k('b'), item('out', { ...at(-1, 0, 50, 20) }))).map((f) => f.title),
    ).toEqual(['out is in the build but not in the mock']);
    expect(
      drift(scr(k('m')), scr(k('b'), item('out2', { ...at(-0.5, 0, 50, 20) }))).map((f) => f.title),
    ).toEqual([]);
    expect(
      drift(scr(k('m')), scr(k('b'), item('out3', { ...at(60.6, 0, 40, 20) }))).map((f) => f.title),
    ).toEqual(['out3 is in the build but not in the mock']);
    expect(
      drift(scr(k('m')), scr(k('b'), item('out4', { ...at(0, 30.6, 40, 10) }))).map((f) => f.title),
    ).toEqual(['out4 is in the build but not in the mock']);
  });
  it('leaves out a control named by two or more things inside it, unless the author named it', () => {
    const parts = [item('one', at(5, 5, 20, 20)), item('two', at(40, 5, 20, 20))];
    const ctl = (over: Partial<Item> = {}) =>
      item('Sort', { kind: 'control', ...at(0, 0, 100, 40), ...over });
    expect(
      drift(scr(ctl(), ...parts), scr(...parts.map((p) => ({ ...p, id: p.id + 'b' })))).map(
        (f) => f.title,
      ),
    ).toEqual([]);
    expect(
      drift(
        scr(ctl({ explicit: true }), ...parts),
        scr(...parts.map((p) => ({ ...p, id: p.id + 'b' }))),
      ).map((f) => f.title),
    ).toEqual(['Sort is in the mock but missing from the build']);
    expect(drift(scr(ctl(), parts[0]), scr(parts[0])).map((f) => f.title)).toEqual([
      'Sort is in the mock but missing from the build',
    ]);
    // a box inside is no thing, and one half a pixel outside is out
    expect(
      drift(
        scr(ctl(), parts[0], item('bx', { kind: 'box', ...at(40, 5, 20, 20) })),
        scr(parts[0]),
      ).map((f) => f.title),
    ).toEqual(['Sort is in the mock but missing from the build']);
    expect(
      drift(scr(ctl(), parts[0], item('two', at(-1, 5, 20, 20))), scr(parts[0])).map(
        (f) => f.title,
      ),
    ).toContain('Sort is in the mock but missing from the build');
  });
});

describe('matchesMock: icons', () => {
  const icon = (id: string, x: number, y: number, label = `the icon in ${id}`) =>
    item(id, { kind: 'icon', label, ...at(x, y, 16, 16) });
  it('counts an icon against the piece it sits in', () => {
    const holder = (id: string) =>
      item('Time', { id, key: 'k:"Time"', kind: 'control', ...at(0, 0, 100, 40) });
    const [g] = drift(scr(holder('m'), icon('i1', 4, 4, 'the icon in Time')), scr(holder('b')));
    expect(g.title).toBe('the icon in Time is in the mock but missing from the build');
    expect(g.measured).toBe('the mock has 1 here, the build 0; it is at 4,4 in the mock');
    expect(g.drift).toBe('missing');
    expect(g.name).toBe('the icon in Time');
    expect(g.other).toBe('i1');
    const [e] = drift(scr(holder('m')), scr(holder('b'), icon('i2', 4, 4, 'the icon in Time')));
    expect(e.title).toBe('the icon in Time is in the build but not in the mock');
    expect(e.measured).toBe('the build has 1 here, the mock 0');
    expect(e.drift).toBe('extra');
    expect(e.other).toBeUndefined();
    // one each there
    expect(drift(scr(holder('m'), icon('i1', 4, 4)), scr(holder('b'), icon('i2', 4, 4)))).toEqual(
      [],
    );
    // two in the mock, one in the build: the second is missing, saying how many of
    const two = drift(
      scr(holder('m'), icon('i1', 4, 4), icon('i3', 30, 4)),
      scr(holder('b'), icon('i2', 4, 4)),
    );
    expect(two.map((f) => f.measured)).toEqual([
      'the mock has 2 here, the build 1; it is at 30,4 in the mock',
    ]);
  });
  it('takes two icons on one line, 30px apart or less, for the same one', () => {
    const holder = (id: string, y: number) =>
      item('H', { id, key: 'k:"H"', kind: 'control', ...at(0, y, 100, 40) });
    const run = (y: number) =>
      drift(scr(holder('m', 100), icon('mi', 4, 4)), scr(holder('b', 20), icon('bi', 4, y))).filter(
        (f) => f.drift !== 'differs',
      );
    expect(run(34)).toEqual([]);
    expect(run(34.2)).toHaveLength(2);
  });
  it('puts an icon with the smallest piece round it, and not with another icon or a box', () => {
    const big = (id: string) =>
      item('Big', { id, key: 'k:"Big"', kind: 'control', ...at(0, 0, 200, 100) });
    const small = (id: string) =>
      item('Small', { id, key: 'k:"Small"', kind: 'control', ...at(0, 0, 100, 40) });
    // the icon is in Small in the mock and in Big only in the build: each is a miss
    const f = drift(scr(big('m1'), small('m2'), icon('i', 4, 4)), scr(big('b1'), small('b2')));
    expect(f.map((x) => x.title)).toEqual([
      'the icon in i is in the mock but missing from the build',
    ]);
    const lone = drift(scr(big('m1'), icon('i', 150, 80)), scr(big('b1'), icon('j', 150, 80)));
    expect(lone).toEqual([]);
  });
});
