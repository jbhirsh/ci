import { describe, expect, it } from 'vitest';
import { compare, missedKeys, readExceptions, readSidecar } from './compare.ts';
import type { Facts } from './compare.ts';

const shot = (o: object) => ({
  name: 'n',
  path: '/a',
  open: [],
  png: 'n.png',
  generated: true,
  hash: 'h',
  ...o,
});
const facts = (o: Partial<Facts> = {}): Facts => ({
  offered: [{ key: '/a', via: 'a link' }],
  sidecar: { shots: [shot({})] },
  pngs: new Set(['n.png']),
  exceptions: undefined,
  attempts: new Map(),
  ...o,
});
const kinds = (f: Facts) => compare(f).findings.map((x) => x.kind);

describe('compare, each project that found a key', () => {
  const PHONE = '-mobile-web-linux.png';
  // The desktop project's name ends the phone's, so a phone picture ends with both.
  const DESKTOP = '-web-linux.png';
  const on = (projects: string[], ...pngs: string[]) =>
    facts({
      offered: [{ key: '/a', via: 'a link', on: projects }],
      sidecar: { shots: pngs.map((png) => shot({ png })) },
      pngs: new Set(pngs),
    });

  it('passes when each has its own shot', () => {
    expect(compare(on([DESKTOP, PHONE], `n${DESKTOP}`, `n${PHONE}`)).findings).toEqual([]);
  });

  it('fails a project with no shot though another has one, and names it', () => {
    expect(compare(on([DESKTOP, PHONE], `n${PHONE}`)).findings).toEqual([
      { kind: 'unshot', key: '/a', message: '/a (reached by a link) has no shot in web-linux' },
    ]);
    expect(compare(on([DESKTOP, PHONE], `n${DESKTOP}`)).findings[0].message).toContain('in mobile-web-linux');
    expect(compare(on([DESKTOP, PHONE])).findings[0].message).toContain('in web-linux and in mobile-web-linux');
  });

  it('asks nothing of a project that did not find the key', () => {
    expect(compare(on([DESKTOP], `n${DESKTOP}`)).findings).toEqual([]);
  });

  it('keeps an exception in force while one project has no shot', () => {
    const f = on([DESKTOP, PHONE], `n${DESKTOP}`);
    f.exceptions = { exceptions: { '/a': 'no phone picture' } };
    f.attempts = new Map([['/a', 'boom']]);
    expect(compare(f).findings).toEqual([]);
  });
});

describe('missedKeys', () => {
  const [D, P] = ['-web-linux.png', '-phone-linux.png'];
  const [K, A, B] = ['/g/:id › region:Rules', '/g/a', '/g/b'];
  const KB = '/g/:id › page:b › region:Rules';
  const offered = (all: Record<string, Record<string, string>>) =>
    Object.entries(all).map(([key, at]) => ({ key, via: 'a link', on: Object.keys(at), at }));
  const both = { [D]: [A, B], [P]: [A, B] };
  const found = (all: Record<string, Record<string, string>>, looked: Record<string, string[]> = both) =>
    missedKeys(offered(all), looked);
  const passed = { [K]: { [D]: A, [P]: A }, [KB]: { [D]: B } };

  it('names what one project passed over on a page it looked inside, having opened it on another', () => {
    expect(found(passed)).toEqual([{ key: KB, project: P }]);
  });

  it('leaves a page the project never looked inside, and a crawl that says nothing of its pages', () => {
    expect(found(passed, { [D]: [A, B], [P]: [A] })).toEqual([]);
    expect(found(passed, {})).toEqual([]);
  });

  it('leaves what a project opens on no page of the route: that is its layout', () => {
    expect(found({ [K]: { [D]: A }, [KB]: { [D]: B }, '/g/:id › dialog:Rules': { [P]: A } })).toEqual([]);
  });

  it('leaves a thing the other found on that page under another key, as routes have other first pages', () => {
    expect(found({ [K]: { [D]: A, [P]: B }, '/g/:id › page:a › region:Rules': { [P]: A }, [KB]: { [D]: B } })).toEqual(
      [],
    );
  });

  it('leaves a key both found, each under its own first page', () => {
    expect(found({ [K]: { [D]: A, [P]: B } })).toEqual([]);
  });

  it('leaves a pop-up, whose button the crawl may not click on a later page', () => {
    for (const opened of ['dialog:Help', 'region:Rules › dialog:Help']) {
      const popups = { [`/g/:id › ${opened}`]: { [P]: A }, [`/g/:id › page:b › ${opened}`]: { [D]: B } };
      expect(found(popups)).toEqual([]);
    }
  });

  it('names a tab and a step passed over', () => {
    for (const opened of ['region:Rules › tab:2', 'step:Start']) {
      const all = { [`/g/:id › ${opened}`]: { [D]: A, [P]: A }, [`/g/:id › page:b › ${opened}`]: { [D]: B } };
      expect(found(all)).toEqual([{ key: `/g/:id › page:b › ${opened}`, project: P }]);
    }
  });

  it('leaves a page itself, and a key that names no page or project', () => {
    expect(found({ '/g/:id': { [D]: A, [P]: A }, '/g/:id › page:b': { [D]: B } })).toEqual([]);
    expect(missedKeys([{ key: KB, via: 'a link' }], both)).toEqual([]);
    expect(missedKeys([{ key: KB, via: 'a link', on: [D] }], both)).toEqual([]);
  });

  const report = (exceptions?: Record<string, string>) =>
    compare(
      facts({
        offered: offered(passed),
        looked: both,
        exceptions: exceptions && { exceptions },
      }),
    ).findings.filter((f) => f.key === KB);

  it('fails the report, and says which crawl passed it over', () => {
    expect(report().filter((f) => f.kind === 'missed')).toEqual([
      { kind: 'missed', key: KB, message: `${KB} was found, but the phone-linux crawl passed it over on that page` },
    ]);
  });

  it('takes an exception with a reason, and calls it stale neither then nor shot', () => {
    expect(report({ [KB]: 'the phone alone' }).map((f) => f.kind)).not.toContain('missed');
    expect(report({ [KB]: 'the phone alone' }).map((f) => f.kind)).not.toContain('stale-exception');
    const shownToo = compare(
      facts({
        offered: offered(passed),
        looked: both,
        sidecar: {
          shots: [
            shot({
              path: A,
              open: [
                { role: 'page', name: 'b' },
                { role: 'region', name: 'Rules' },
              ],
            }),
          ],
        },
        exceptions: { exceptions: { [KB]: 'the phone alone' } },
      }),
    );
    expect(shownToo.findings.filter((f) => f.kind === 'stale-exception')).toEqual([]);
  });

  it('lets the same exception excuse a shot CI tried and failed', () => {
    const tried = compare(
      facts({
        offered: offered(passed),
        looked: both,
        attempts: new Map([[KB, 'it timed out']]),
        exceptions: { exceptions: { [KB]: 'the phone alone' } },
      }),
    ).findings.filter((f) => f.key === KB);
    expect(tried).toEqual([]);
  });

  it('asks for a reason when the exception gives none', () => {
    expect(report({ [KB]: '' }).map((f) => f.kind)).toContain('missed');
  });
});

describe('compare', () => {
  it('passes when every offered key has a shot with its picture', () => {
    expect(compare(facts())).toMatchObject({
      findings: [],
      extra: [],
      exceptionCount: 0,
      handwrittenCount: 0,
    });
  });

  it('fails an offered key with no shot, saying how it was reached', () => {
    const r = compare(
      facts({
        offered: [
          { key: '/a', via: 'a link' },
          { key: '/a › dialog:Add', via: 'the Add button' },
        ],
      }),
    );
    expect(r.findings).toEqual([
      {
        kind: 'unshot',
        key: '/a › dialog:Add',
        message: '/a › dialog:Add (reached by the Add button) has no shot',
      },
    ]);
  });

  it('folds a shot taken at a concrete path to the crawl pattern', () => {
    const f = facts({
      offered: [{ key: '/rules/:param', via: 'a link' }],
      sidecar: { shots: [shot({ path: '/rules/catan' })] },
    });
    expect(kinds(f)).toEqual([]);
  });

  it('does not take the sidecar at its word: the picture must exist', () => {
    expect(kinds(facts({ pngs: new Set() }))).toEqual(['bad-sidecar', 'unshot']);
    expect(kinds(facts({ sidecar: { shots: 3 } }))).toEqual(['bad-sidecar', 'unshot']);
    expect(kinds(facts({ sidecar: { shots: [{ name: 1 }] } }))).toEqual(['bad-sidecar', 'unshot']);
  });

  it('accepts an exception only when CI failed to shoot the key', () => {
    const f = {
      offered: [{ key: '/b', via: 'x' }],
      exceptions: { exceptions: { '/b': 'the browser prompt' } },
    };
    expect(kinds(facts({ ...f, attempts: new Map([['/b', 'timeout']]) }))).toEqual([]);
    expect(kinds(facts(f))).toEqual(['stale-exception']);
  });

  it('fails an exception with no reason, or on a key that is shot', () => {
    expect(kinds(facts({ offered: [{ key: '/b', via: 'x' }], exceptions: { exceptions: { '/b': ' ' } } }))).toEqual([
      'no-reason',
    ]);
    expect(kinds(facts({ exceptions: { exceptions: { '/a': 'why' } } }))).toEqual(['stale-exception']);
  });

  it('refuses an exceptions file of the wrong shape', () => {
    expect(kinds(facts({ exceptions: { nope: 1 } }))).toEqual(['bad-exceptions']);
  });

  it('holds a handwritten shot to a why from the list', () => {
    const hand = (o: object) => ({
      shots: [shot({}), shot({ name: 'h', png: 'h.png', generated: false, hash: 'x', ...o })],
    });
    const pngs = new Set(['n.png', 'h.png']);
    expect(kinds(facts({ pngs, sidecar: hand({ why: 'error' }) }))).toEqual([]);
    expect(kinds(facts({ pngs, sidecar: hand({}) }))).toEqual(['missing-why']);
    expect(kinds(facts({ pngs, sidecar: hand({ why: 'because' }) }))).toEqual(['missing-why']);
    expect(compare(facts({ pngs, sidecar: hand({ why: 'empty' }) })).handwrittenCount).toBe(1);
  });

  it('fails a handwritten shot identical to the generated one', () => {
    const sidecar = {
      shots: [shot({}), shot({ name: 'h', png: 'h.png', generated: false, why: 'filled' })],
    };
    expect(kinds(facts({ pngs: new Set(['n.png', 'h.png']), sidecar }))).toEqual(['redundant']);
  });

  it('notes a shot of a key the crawl never found, without failing', () => {
    const r = compare(
      facts({
        sidecar: {
          shots: [
            shot({}),
            shot({
              name: 'e',
              path: '/err',
              png: 'e.png',
              generated: false,
              why: 'error',
              hash: 'q',
            }),
          ],
        },
        pngs: new Set(['n.png', 'e.png']),
      }),
    );
    expect(r.findings).toEqual([]);
    expect(r.extra).toEqual(['/err']);
  });
});

describe('readers', () => {
  it('read no exceptions file as none', () => expect(readExceptions(undefined)).toEqual({ entries: [], problems: [] }));
  it('read a sidecar of anything without throwing', () => {
    for (const v of [null, 1, 'x', [], {}, { shots: null }]) expect(readSidecar(v).problems.length).toBe(1);
  });
});

describe('readSidecar, each field on its own', () => {
  const good = { name: 'n', path: '/', png: 'a.png', open: [{ role: 'dialog', name: 'D' }] };
  const bad = (patch: object) => readSidecar({ shots: [{ ...good, ...patch }] });

  it('keeps a good shot, with its optional parts', () => {
    const { shots, problems } = bad({ generated: true, why: 'error', hash: 'h' });
    expect(problems).toEqual([]);
    expect(shots).toEqual([{ ...good, generated: true, why: 'error', hash: 'h' }]);
    expect(bad({ why: 3, hash: 4, generated: 'yes' }).shots[0]).toMatchObject({
      generated: false,
      why: undefined,
      hash: undefined,
    });
  });

  it.each([
    ['a name that is not text', { name: 1 }],
    ['a path that is not text', { path: 1 }],
    ['a png that is not text', { png: 1 }],
    ['an open that is not a list', { open: 'x' }],
    ['an open entry that is null', { open: [null] }],
    ['an open entry that is a list', { open: [[]] }],
    ['an open entry without a role', { open: [{ name: 'D' }] }],
    ['an open entry without a name', { open: [{ role: 'dialog' }] }],
    ['an open entry whose role is a number', { open: [{ role: 1, name: 'D' }] }],
    ['an open entry whose name is a number', { open: [{ role: 'dialog', name: 1 }] }],
  ])('reports %s', (_what, patch) => {
    const r = bad(patch);
    expect(r.shots).toEqual([]);
    expect(r.problems).toEqual(['shot 0 is not { name, path, open, png }']);
  });

  it('reports a shot that is not an object, or is a list', () => {
    expect(readSidecar({ shots: [null, [], 'x'] }).problems).toHaveLength(3);
  });

  it('reports a sidecar without a shots list', () => {
    expect(readSidecar({}).problems).toEqual(['the sidecar has no `shots` list']);
    expect(readSidecar(null).problems).toHaveLength(1);
    expect(readSidecar([]).problems).toHaveLength(1);
  });
});

describe('readExceptions, each field on its own', () => {
  it('is none when absent, and trims a reason', () => {
    expect(readExceptions(undefined)).toEqual({ entries: [], problems: [] });
    expect(readExceptions({ exceptions: { k: '  why  ', j: 3 } })).toEqual({
      entries: [
        { key: 'k', reason: 'why' },
        { key: 'j', reason: '' },
      ],
      problems: [],
    });
  });

  it('refuses any other shape, with no entries', () => {
    for (const raw of [null, [], {}, { exceptions: [] }, { exceptions: null }]) {
      const r = readExceptions(raw);
      expect(r.entries).toEqual([]);
      expect(r.problems).toHaveLength(1);
    }
  });
});
