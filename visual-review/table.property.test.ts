import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parts } from '../lib/test-parts.ts';
import { allPictures, frontOf, keyOf, leftOut, lines, pick, rank, renderTable, screenOf } from './table.ts';
import type { Change } from './compare.ts';

/** BoardGames' columns and sift's: a state's theme in its name, or in a column. */
const COLUMNS = [
  [
    { label: 'Phone', file: ['{state}-visual-phone-webkit-linux.png'] },
    { label: 'Desktop', file: ['{state}-visual-webkit-linux.png'] },
  ],
  [
    { label: 'Light', file: ['light-{state}.png'] },
    { label: 'Dark', file: ['dark-{state}.png'] },
  ],
];
const BASE = '0123456789abcdef0123456789abcdef01234567';
const LOOK = {
  places: [{ x: 1, y: 1, w: 2, h: 2 }],
  zoom: { x: 0, y: 0, w: 4, h: 4 },
  scale: 4,
  width: 400,
  height: 800,
};

/** One shot's change: a state and a column's file, or a name no column takes. */
const shot = (columns: number) =>
  fc
    .record({
      state: fc.stringMatching(/^[a-z][a-z0-9]{0,6}(-(dark|light))?$/),
      pattern: fc.nat({ max: 2 }),
      kind: fc.constantFrom('changed', 'added', 'removed') as fc.Arbitrary<Change['kind']>,
      ratio: fc.double({ min: 0, max: 1, noNaN: true }),
      resized: fc.boolean(),
      minor: fc.option(fc.boolean(), { nil: undefined }),
    })
    .map(({ state, pattern, kind, ratio, resized, minor }): Change => {
      const file =
        pattern === 2 ? `other/${state}.webp` : `v/${COLUMNS[columns][pattern].file[0].replace('{state}', state)}`;
      if (kind !== 'changed') return { file, kind, after: 'x' };
      const change: Change = {
        file,
        kind,
        ratio,
        ...(resized ? { resized: true as const } : {}),
        diff: Buffer.from('d'),
        after: 'x',
      };
      return minor === undefined || resized ? change : { ...change, look: { ...LOOK, large: minor } };
    });

/** Up to 120 changes of distinct shots, and the columns they pair by. */
const result = fc
  .nat({ max: 1 })
  .chain((columns) =>
    fc
      .uniqueArray(shot(columns), { maxLength: 120, selector: (c) => c.file })
      .map((changes) => ({ changes, columns: COLUMNS[columns] })),
  );
const limit = fc.nat({ max: 200 });
/** A quarter of fast-check's own 100 runs, for a property split in four. */
const QUARTER = { numRuns: 25 };
const TENTH = { numRuns: 10 };

describe('pick, for any changes and limit', () => {
  it.each(parts(10))(
    'takes no more than the limit, none twice, each one of the pictures the rows have (part %i)',
    async () => {
      await fc.assert(
        fc.property(result, limit, ({ changes, columns }, n) => {
          const rows = lines(changes, columns);
          const all = new Set(allPictures(rows).map(keyOf));
          const picked = pick(rows, n).map(keyOf);
          expect(picked.length).toBeLessThanOrEqual(n);
          expect(new Set(picked).size).toBe(picked.length);
          for (const key of picked) expect(all.has(key)).toBe(true);
        }),
        TENTH,
      );
    },
  );

  it.each(parts(10))("is today's list when they all fit (part %i)", async () => {
    await fc.assert(
      fc.property(result, limit, ({ changes, columns }, n) => {
        const rows = lines(changes, columns);
        const all = allPictures(rows);
        fc.pre(all.length <= n);
        expect(pick(rows, n)).toEqual(all);
        expect(leftOut(rows, pick(rows, n))).toEqual([]);
      }),
      TENTH,
    );
  });

  it.each(parts(5))(
    "over the limit, is whole rows in rank's order, the last one cut: new dark phone shots are the last to go (part %i)",
    async () => {
      await fc.assert(
        fc.property(result, limit, ({ changes, columns }, any) => {
          const rows = lines(changes, columns);
          const all = allPictures(rows).length;
          fc.pre(all > 0);
          // drawn below what the rows have, as most limits are above it
          const n = any % all;
          // A picture names its row by file, so the files must be told apart.
          fc.pre(new Set(rows.map((r) => r.change.file)).size === rows.length);
          const front = frontOf(rows);
          const rankOf = new Map(rows.map((r) => [r.change.file, rank(r, front)]));
          const picked = pick(rows, n);
          expect(picked).toHaveLength(n);
          // Rank-tied rows follow the sort (larger screen first, phone before desktop), so only rank
          // is checked.
          const ranks = [...new Set(picked.map((p) => p.file))].map((f) => rankOf.get(f) as number);
          expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
          // No row of a worse rank is shown while a better one is left out.
          const shown = new Set(picked.map((p) => p.file));
          const worst = Math.max(...ranks);
          for (const row of rows) {
            if (!shown.has(row.change.file)) expect(rank(row, front)).toBeGreaterThanOrEqual(worst);
          }
        }),
        { numRuns: 20 },
      );
    },
  );

  it.each(parts(4))(
    'shows every screen up front: a row of it is in the front, whatever its names (part %i)',
    async () => {
      await fc.assert(
        fc.property(result, ({ changes, columns }) => {
          const rows = lines(changes, columns);
          const front = frontOf(rows);
          for (const screen of new Set(rows.map(screenOf))) {
            expect(rows.some((r) => screenOf(r) === screen && front.has(r))).toBe(true);
          }
        }),
        QUARTER,
      );
    },
  );

  it.each(parts(4))('gives the same pictures for the same changes in any order (part %i)', async () => {
    await fc.assert(
      fc.property(
        result.chain(({ changes, columns }) =>
          fc.shuffledSubarray(changes, { minLength: changes.length }).map((shuffled) => ({
            changes,
            shuffled,
            columns,
          })),
        ),
        limit,
        ({ changes, shuffled, columns }, n) => {
          expect(pick(lines(shuffled, columns), n)).toEqual(pick(lines(changes, columns), n));
        },
      ),
      QUARTER,
    );
  });
});

describe('leftOut, for any changes and limit', () => {
  it.each(parts(4))('splits the screens: one left out has no picture, every other at least one (part %i)', async () => {
    await fc.assert(
      fc.property(result, limit, ({ changes, columns }, n) => {
        const rows = lines(changes, columns);
        const shown = new Set(pick(rows, n).map((p) => p.file));
        const left = new Set(leftOut(rows, pick(rows, n)));
        for (const screen of new Set(rows.map(screenOf))) {
          const any = rows.some((r) => screenOf(r) === screen && shown.has(r.change.file));
          expect(left.has(screen)).toBe(!any);
        }
      }),
      QUARTER,
    );
  });
});

describe('renderTable, for any changes and limit', () => {
  it.each(parts(4))(
    'never throws, keeps no left-out screen in its rows, and counts every screen (part %i)',
    async () => {
      await fc.assert(
        fc.property(result, limit, ({ changes, columns }, n) => {
          const rows = lines(changes, columns);
          fc.pre(rows.length > 0);
          const picked = pick(rows, n);
          const links = new Map(picked.map((p) => [keyOf(p), `https://u/${keyOf(p)}`]));
          const left = leftOut(rows, picked);
          const md = renderTable({
            rows,
            links,
            base: BASE,
            repo: 'o/r',
            minor: 0.001,
            left,
            needed: allPictures(rows).length,
          });
          const screens = new Set(rows.map(screenOf)).size;
          expect(md).toContain(`${screens} screen${screens === 1 ? '' : 's'} changed`);
          for (const row of rows) {
            if (left.includes(screenOf(row))) expect(md).not.toContain(`alt="${row.label},`);
          }
        }),
        QUARTER,
      );
    },
  );

  it('puts a state and its -dark and -light twins on one screen, never throwing (ci#239)', async () => {
    const state = fc.stringMatching(/^[a-z0-9]+(-[a-z0-9]+){0,3}$/).filter((x) => !/-(dark|light)$/.test(x));
    await fc.assert(
      fc.property(state, (name) => {
        const row = (s: string) => ({ state: s, label: s }) as Parameters<typeof screenOf>[0];
        expect(screenOf(row(`${name}-dark`))).toBe(name);
        expect(screenOf(row(`${name}-light`))).toBe(name);
        expect(screenOf(row(name))).toBe(name);
      }),
    );
  });
});
