import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  checkAcknowledged,
  checkCoverage,
  holdsNewLiteral,
  newEntries,
  newLiterals,
  norm,
  stringsOf,
  uncovered,
} from './coverage.ts';
import type { Entry } from './coverage.ts';
import { inventoryKey, taken } from './inventory.ts';
import { readManifest } from './run.ts';

const e = (role: string, name: string): Entry => ({ role, name });

describe('newEntries', () => {
  it('keeps what the build has and main lacks, once, a control over plain text', () => {
    const found = newEntries(
      [e('text', 'Time'), e('button', 'Time'), e('button', 'Time'), e('button', 'Sort')],
      [e('button', 'Sort')],
    );
    expect(found).toEqual([e('button', 'Time')]);
  });
  it('leaves out a name main has, in any role, whatever its case or spacing', () => {
    expect(newEntries([e('button', 'Show  GAMES'), e('text', 'Filters · 3')], [e('text', 'show games')])).toEqual([
      e('text', 'Filters · 3'),
    ]);
  });
  it('finds nothing when both are the same', () => {
    expect(newEntries([e('button', 'A')], [e('button', 'A')])).toEqual([]);
  });
});

describe('uncovered', () => {
  const fresh = [e('button', 'Time'), e('radio', 'Players')];
  it('passes names a state measured, by case, whitespace and as whole words of a longer label', () => {
    expect(uncovered(fresh, ['  TIME ', 'Players: 4'])).toEqual([]);
  });
  it('names each one no state shows, with its role', () => {
    expect(uncovered(fresh, ['Time'])).toEqual([
      'coverage: "Players" is new in the build (a radio) and no state shows it: add a state that opens it',
    ]);
  });
  it('does not take part of a word for the name', () => {
    expect(uncovered([e('button', 'Time')], ['Timeline'])).toHaveLength(1);
  });
  it('accepts a name the manifest acknowledges with its reason', () => {
    expect(uncovered(fresh, ['Time'], { players: 'only shown signed in' })).toEqual([]);
  });
});

describe('norm', () => {
  it('reads words only', () => {
    expect(norm(' Time:  Any ')).toBe('time any');
  });
});

describe('manifest validation', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'cov-'));
  const write = (extra: object) => {
    const f = path.join(dir, 'states.json');
    writeFileSync(
      f,
      JSON.stringify({
        out: 'o',
        states: [{ name: 'a', url: 'http://x/', notChecked: 'why' }],
        ...extra,
      }),
    );
    return f;
  };
  it('reads coverageNotShown names with reasons', () => {
    expect(readManifest(write({ coverageNotShown: { Share: 'owner only' } })).coverageNotShown).toEqual({
      Share: 'owner only',
    });
  });
  it('refuses one without a reason, or not an object', () => {
    expect(() => readManifest(write({ coverageNotShown: { Share: '' } }))).toThrow('coverageNotShown');
    expect(() => readManifest(write({ coverageNotShown: ['Share'] }))).toThrow('coverageNotShown');
    expect(checkAcknowledged('f', undefined)).toEqual({});
  });
});

describe('checkCoverage', () => {
  const browser = (pages: Record<string, Entry[]>) => () => {
    let url = '';
    return Promise.resolve({
      newPage: () =>
        Promise.resolve({
          goto: (u: string) => Promise.resolve((url = u)),
          evaluate: () => Promise.resolve(pages[url] ?? []),
        }),
      close: () => Promise.resolve(undefined),
    } as never);
  };
  const m = (main?: string) => ({
    out: mkdtempSync(path.join(tmpdir(), 'cov-')),
    states: [{ name: 'a', url: 'http://b/', main, notChecked: 'why' }],
  });
  it('fails a new name no result shows, and says so when no state names a main', async () => {
    const open = browser({ 'http://b/': [e('button', 'Time')], 'http://m/': [] });
    expect((await checkCoverage(m('http://m/'), {}, open)).failures).toHaveLength(1);
    expect((await checkCoverage(m(), {}, open)).failures[0]).toContain('"main"');
  });
  it("reads a page the run's capture already read from that reading, without opening it", async () => {
    const opened: string[] = [];
    const open = () =>
      Promise.resolve({
        newPage: () => {
          let url = '';
          return Promise.resolve({
            goto: (u: string) => Promise.resolve((opened.push(u), (url = u))),
            evaluate: () => Promise.resolve(url === 'http://m/' ? [] : [e('button', 'Other')]),
          });
        },
        close: () => Promise.resolve(undefined),
      } as never);
    taken.set(inventoryKey('http://b/', [], 402, 874), [e('button', 'Time')]);
    try {
      const r = await checkCoverage(m('http://m/'), {}, open);
      expect(r.failures).toHaveLength(1);
      expect(r.failures[0]).toContain('Time');
      expect(opened).not.toContain('http://b/');
      expect(opened).toContain('http://m/');
    } finally {
      taken.clear();
    }
  });
});

describe('the page', () => {
  it('is refused while coverage has failures, and a findings page is not', async () => {
    const { runPage } = await import('./cli.ts');
    const { writeCoverage } = await import('./coverage.ts');
    const dir = mkdtempSync(path.join(tmpdir(), 'cov-'));
    writeCoverage(dir, { failures: ['coverage: "Time" is new'], checked: 3 });
    expect(await runPage(dir, new Map())).toBe(1);
  });
});

describe('uncovered: numbers are any number', () => {
  it('counts "Show 2 more keywords" as shown by a row saying "Show 3 more keywords"', () => {
    const fresh = [{ role: 'button', name: 'Show 2 more keywords' }];
    expect(uncovered(fresh, ['Show 3 more keywords'])).toEqual([]);
  });
  it('still fails when the words differ', () => {
    const fresh = [{ role: 'button', name: 'Show 2 more keywords' }];
    expect(uncovered(fresh, ['Show 3 more tags'])).toHaveLength(1);
  });
});

describe('newLiterals and holdsNewLiteral', () => {
  const main = "const a=`No `+n+` match your filters.`; const b='Filtering for ';";
  const build = main + " const c=`Show `+n+` more keywords`; const d='Filters ';";
  it('finds the literals only the build has', () => {
    expect(newLiterals(build, main)).toEqual(['Show', 'more keywords', 'Filters']);
  });
  it('calls a name new when it holds one of them, whatever number or noun is inside it', () => {
    const lits = newLiterals(build, main);
    expect(holdsNewLiteral('Show 2 more keywords', lits)).toBe(true);
  });
  it("does not call main's own sentence new, though its pieces are joined with a noun", () => {
    const lits = newLiterals(build, main);
    expect(holdsNewLiteral('No wishlist games match your filters.', lits)).toBe(false);
    expect(holdsNewLiteral('Filtering for 4 players and Strategy', lits)).toBe(false);
  });
});

describe('stringsOf', () => {
  it('reads strings, template pieces around holes, and nested templates, not comments or regexes', () => {
    const code =
      "var a='it\\'s fine here'; var b=`Show ${n} more ${`inner text`} keywords`; // not this one\n var r=/quote ' in a regex/g; var c=\"double quoted\";";
    const got = stringsOf(code);
    expect(got.has("it's fine here")).toBe(true);
    expect(got.has('Show')).toBe(true);
    expect(got.has('more')).toBe(true);
    expect(got.has('inner text')).toBe(true);
    expect(got.has('keywords')).toBe(true);
    expect(got.has('double quoted')).toBe(true);
    expect([...got].some((s) => /not this one|in a regex/.test(s))).toBe(false);
  });
});
