import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parts } from './test-parts.ts';
import { pairBaselines, parseColumns, stateOf } from './baselines.ts';

// File names come from a pull request: any segment a path may hold, biased
// toward the shapes baselines have.
const segment = fc.oneof(
  fc.stringMatching(/^[\w.{}$&()[\]+*?^|\\ -]{1,12}$/),
  fc.constantFrom('a-snapshots', 'b-snapshots', 'shots', 'src', 'x'),
);
const name = fc.oneof(
  fc
    .tuple(
      fc.stringMatching(/^[\w-]{1,10}$/),
      fc.constantFrom('-phone.png', '-desktop.png', '-firefox.png', '.png', '.txt'),
    )
    .map(([a, b]) => a + b),
  segment,
);
const filename = fc
  .tuple(fc.array(segment, { minLength: 0, maxLength: 3 }), name)
  .map(([dirs, base]) => [...dirs, base].join('/'));
const status = fc.constantFrom('added', 'removed', 'modified');
/** A changed shot: its paths follow its status, its folder is its directory. */
const entry = fc.tuple(filename, status).map(([file, st]) => ({
  before: st === 'added' ? null : file,
  after: st === 'removed' ? null : file,
  status: st,
  folder: file.split('/').slice(0, -1).join('/'),
}));
const pattern = fc
  .tuple(fc.stringMatching(/^[\w.$&()+-]{0,6}$/), fc.stringMatching(/^[\w.$&()+-]{0,10}$/))
  .map(([head, tail]) => `${head}{state}${tail}.png`);
const columns = fc
  .uniqueArray(fc.stringMatching(/^[A-Z][a-z]{0,6}$/), { minLength: 0, maxLength: 3 })
  .chain((labels) =>
    fc.tuple(
      ...labels.map((label) => fc.array(pattern, { minLength: 1, maxLength: 3 }).map((file) => ({ label, file }))),
    ),
  );
/** The name a pattern gives a state. */
const fill = (p: string, state: string) => p.replace('{state}', () => state);

describe('pairing, for any changed files', () => {
  it.each(parts(4))('never throws, and puts every changed shot in one cell or in unpaired (part %i)', async () => {
    await fc.assert(
      fc.property(fc.array(entry, { maxLength: 30 }), columns, (changed, cols) => {
        const { rows, unpaired } = pairBaselines(changed, cols);
        const placed = [...rows.flatMap((r) => Object.values(r.cells)), ...unpaired];
        expect(placed).toHaveLength(changed.length);
        for (const c of changed) expect(placed.filter((p) => p === c)).toHaveLength(1);
        for (const row of rows) {
          expect(Object.keys(row.cells).length).toBeGreaterThan(0);
          const labels = cols.map((c) => c.label);
          expect(Object.keys(row.cells)).toEqual(labels.filter((l) => row.cells[l]));
        }
      }),
      { numRuns: 25 },
    );
  });

  it.each(parts(4))(
    'moves a removed column’s shots to another column or to unpaired, and no others (part %i)',
    async () => {
      await fc.assert(
        fc.property(fc.array(entry, { maxLength: 30 }), columns, (changed, cols) => {
          fc.pre(cols.length > 0);
          const all = pairBaselines(changed, cols);
          const fewer = pairBaselines(changed, cols.slice(1));
          const inFirst = all.rows.flatMap((r) => (r.cells[cols[0].label] ? [r.cells[cols[0].label]] : []));
          // What stayed unpaired stays so; the first column's files go elsewhere.
          for (const c of all.unpaired) expect(fewer.unpaired).toContain(c);
          for (const c of fewer.unpaired) expect([...all.unpaired, ...inFirst]).toContain(c);
          if (cols.length === 1) expect(fewer.unpaired).toHaveLength(changed.length);
        }),
        { numRuns: 25 },
      );
    },
  );
});

describe('stateOf, for any pattern and name', () => {
  it('reads back the state a pattern was filled with', async () => {
    await fc.assert(
      fc.property(pattern, fc.stringMatching(/^[^/]{1,20}$/), (p, state) => {
        expect(stateOf(p, fill(p, state))).toBe(state);
      }),
    );
  });

  it('gives a state only for a name it fills back to', async () => {
    await fc.assert(
      fc.property(pattern, name, (p, base) => {
        const state = stateOf(p, base);
        const sound = state !== null && state.length > 0 && !state.includes('/') && fill(p, state) === base;
        expect(state === null || sound).toBe(true);
      }),
    );
  });
});

describe('parseColumns, for any setting', () => {
  // A setting is whatever an app's .github/ci.json holds, biased toward the
  // shape columns have.
  const column = fc.record(
    {
      label: fc.oneof(fc.string(), fc.constantFrom('Phone', 'Desktop', 'A|B')),
      file: fc.oneof(pattern, fc.array(pattern, { maxLength: 3 }), fc.jsonValue()),
      width: fc.oneof(fc.integer(), fc.double(), fc.jsonValue()),
      extra: fc.jsonValue(),
    },
    { requiredKeys: [] },
  );
  const setting = fc.oneof(fc.jsonValue(), fc.array(column, { maxLength: 4 }));

  it('reads back any valid setting', async () => {
    const valid = fc
      .uniqueArray(fc.stringMatching(/^[A-Za-z0-9][\w ()-]{0,10}[A-Za-z0-9]$/), {
        minLength: 1,
        maxLength: 4,
      })
      .chain((labels) =>
        fc.tuple(
          ...labels.map((label) =>
            fc.record(
              {
                label: fc.constant(label),
                file: fc.oneof(pattern, fc.array(pattern, { minLength: 1, maxLength: 3 })),
                width: fc.integer({ min: 1, max: 4000 }),
              },
              { requiredKeys: ['label', 'file'] },
            ),
          ),
        ),
      );
    await fc.assert(
      fc.property(valid, (value) => {
        expect(parseColumns(value, 'visual-review.columns')).toStrictEqual(
          value.map((c) => ({ ...c, file: typeof c.file === 'string' ? [c.file] : c.file })),
        );
      }),
    );
  });

  it('reads it back, or fails naming the key, never otherwise', async () => {
    await fc.assert(
      fc.property(setting, (value) => {
        let columns: ReturnType<typeof parseColumns>;
        try {
          columns = parseColumns(value, 'visual-review.columns');
        } catch (error) {
          expect(error).toBeInstanceOf(Error);
          expect((error as Error).message).toMatch(/^\.github\/ci\.json: visual-review\.columns /);
          return;
        }
        const raw = value as { label: string; file: string | string[]; width?: number }[];
        expect(columns).toStrictEqual(
          raw.map((c) => ({
            label: c.label,
            file: typeof c.file === 'string' ? [c.file] : c.file,
            ...(c.width === undefined ? {} : { width: c.width }),
          })),
        );
      }),
    );
  });
});
