import { describe, expect, it } from 'vitest';
import { jscpdFindings, knipFindings, lycheeFindings } from './report.ts';

describe('knipFindings, on odd shapes', () => {
  it('ignores a file and owners field, even when they hold named items', () => {
    const out = knipFindings(
      { issues: [{ file: 'a.ts', owners: [{ name: 'team' }], exports: [{ name: 'x', line: 2 }] }] },
      'k.json',
    );
    expect(out.count).toBe(1);
    expect(out.markdown).not.toContain('team');
  });

  it('takes a string-or-other file as ?', () => {
    const out = knipFindings({ issues: [{ file: 5, exports: [{ name: 'x' }] }] }, 'k.json');
    expect(out.markdown).toContain('`x` in `?`');
  });

  it('reads items nested in objects of lists, and skips scalars in them', () => {
    const out = knipFindings(
      {
        issues: [
          {
            file: 'a.ts',
            enumMembers: { Color: [{ name: 'Red', line: 3 }], Other: 'text', Num: 4 },
          },
        ],
      },
      'k.json',
    );
    expect(out.count).toBe(1);
    expect(out.markdown).toContain('`Red` in `a.ts:3`');
  });

  it('counts top-level files that are strings only', () => {
    const out = knipFindings({ files: ['old.ts', 5, null], issues: [] }, 'k.json');
    expect(out.count).toBe(1);
    expect(out.markdown).toContain('- `old.ts`');
  });

  it('counts an empty files list as nothing and a true as the file', () => {
    expect(knipFindings({ issues: [{ file: 'a.ts', files: [] }] }, 'k').count).toBe(0);
    expect(knipFindings({ issues: [{ file: 'a.ts', files: [{ nope: 1 }] }] }, 'k').count).toBe(0);
    expect(knipFindings({ issues: [{ file: 'a.ts', files: true }] }, 'k').count).toBe(1);
    const named = knipFindings({ issues: [{ file: 'a.ts', files: [{ name: 'a.ts' }] }] }, 'k');
    expect(named.count).toBe(1);
    expect(named.markdown).toContain('### Unused files (1)\n\n- `a.ts`');
  });

  it('gives no line for a non-number line', () => {
    const out = knipFindings(
      { issues: [{ file: 'a.ts', exports: [{ name: 'x', line: '7' }] }] },
      'k',
    );
    expect(out.markdown).toContain('`x` in `a.ts`');
    expect(out.markdown).not.toContain('a.ts:');
  });

  it('puts the config name in the advice', () => {
    const out = knipFindings({ issues: [{ file: 'a.ts', exports: [{ name: 'x' }] }] }, 'my.jsonc');
    expect(out.markdown).toContain('`entry` in `my.jsonc`');
  });
});

describe('jscpdFindings, on roots', () => {
  const report = (name: string) => ({
    duplicates: [
      {
        lines: 5,
        firstFile: { name, start: 1, end: 5 },
        secondFile: { name: 'z.ts', start: 2, end: 6 },
      },
    ],
  });

  it('strips a root with no trailing slash, only at a folder boundary', () => {
    expect(jscpdFindings(report('/app/src/a.ts'), '/app').markdown).toContain('`src/a.ts:1-5`');
    expect(jscpdFindings(report('/application/a.ts'), '/app').markdown).toContain(
      '`/application/a.ts:1-5`',
    );
  });

  it('strips a root with a trailing slash', () => {
    expect(jscpdFindings(report('/app/src/a.ts'), '/app/').markdown).toContain('`src/a.ts:1-5`');
  });
});

describe('lycheeFindings, as lines', () => {
  it('opens with the advice and lists each doc with its failures', () => {
    const out = lycheeFindings({
      error_map: { 'b.md': [{ url: 'http://x', status: 'Timeout' }], 'a.md': [] },
    });
    expect(out.markdown).toBe(
      [
        'Links in the docs that no longer resolve: dead pages, missing files or images, or anchors that no heading matches. Fix or remove each; a host that refuses scripts goes in a `.lycheeignore` (one URL pattern per line).',
        '',
        '**b.md**',
        '',
        '- http://x — Timeout',
      ].join('\n'),
    );
  });
});
