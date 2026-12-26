import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { prAsks, prCoverage } from './pr.ts';

const NOT_FOUND = new Error('gh: Not Found (HTTP 404)');

/** A collected shots folder: the keys the crawl offered, and the handwritten shot names. */
function shots(keys: string[], handwritten: string[] = []): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'cov-pr-'));
  mkdirSync(path.join(dir, 'coverage'));
  writeFileSync(
    path.join(dir, 'coverage/offered-a.json'),
    JSON.stringify({ offered: keys.map((key) => ({ key, steps: [] })) }),
  );
  writeFileSync(
    path.join(dir, 'coverage/shots-a.jsonl'),
    handwritten
      .map((name) =>
        JSON.stringify({
          name,
          path: '/',
          open: [],
          pngs: [`${name}.png`],
          generated: false,
          why: 'w',
        }),
      )
      .join('\n'),
  );
  return dir;
}

const root = mkdtempSync(path.join(tmpdir(), 'cov-root-'));
mkdirSync(path.join(root, '.github'));
writeFileSync(path.join(root, '.github/ci.json'), JSON.stringify({ gif: { scenarios: 'scripts/gif-scenarios' } }));

const b64 = (s: string) => ({ content: Buffer.from(s).toString('base64'), encoding: 'base64' });

function input(
  over: {
    mine: string;
    before: string | null;
    body?: string;
    files?: object[];
    exceptions?: { head?: unknown; base?: unknown };
    sources?: Record<string, string>;
  },
  seen: string[] = [],
) {
  return {
    api: (method: string, route: string) => {
      seen.push(`${method} ${route}`);
      if (route.includes('/contents/visual-coverage.json?ref=h')) {
        if (over.exceptions?.head === undefined) throw NOT_FOUND;
        return b64(JSON.stringify(over.exceptions.head));
      }
      if (route.includes('/contents/visual-coverage.json?ref=b')) {
        if (over.exceptions?.base === undefined) throw NOT_FOUND;
        return b64(JSON.stringify(over.exceptions.base));
      }
      if (route.includes('/contents/')) {
        const file = route.split('/contents/')[1].split('?')[0];
        if (over.sources?.[file] === undefined) throw NOT_FOUND;
        return b64(over.sources[file]);
      }
      if (route.includes('/files')) return over.files ?? [];
      throw new Error(route);
    },
    repo: 'o/r',
    number: 3,
    head: 'h',
    base: 'b',
    body: over.body ?? '',
    mine: over.mine,
    before: over.before,
    root,
  };
}

describe('prCoverage', () => {
  it('asks nothing of a PR that adds nothing', () => {
    expect(prCoverage(input({ mine: shots(['/', '/a']), before: shots(['/', '/a']) }))).toBeUndefined();
  });

  it('asks nothing when main has no coverage data to compare with', () => {
    expect(prCoverage(input({ mine: shots(['/', '/a']), before: shots([]) }))).toBeUndefined();
    expect(prCoverage(input({ mine: shots(['/', '/a']), before: null }))).toBeUndefined();
  });

  it('holds a new screen that no GIF scenario opens', () => {
    const c = prCoverage(input({ mine: shots(['/', '/new']), before: shots(['/']) }));
    expect(c?.blocked).toContain('new: /new has no GIF');
  });

  it('lets a new screen through when a scenario of the PR opens it', () => {
    const c = prCoverage(
      input({
        mine: shots(['/', '/new']),
        before: shots(['/']),
        body: '<!-- pr-gif:new -->',
        files: [{ filename: 'scripts/gif-scenarios/new.ts', status: 'added', patch: '+x' }],
        sources: { 'scripts/gif-scenarios/new.ts': "await page.goto('/new')" },
      }),
    );
    expect(c?.blocked).toBeNull();
    expect(c?.what).toBe('GIF in place');
  });

  it('holds new exceptions and handwritten scenarios until the box is ticked', () => {
    const base = shots(['/'], ['old']);
    const mine = shots(['/'], ['old', 'fresh']);
    const exceptions = { head: { exceptions: { '/x': 'why' } }, base: { exceptions: {} } };
    const held = prCoverage(input({ mine, before: base, exceptions }));
    expect(held?.blocked).toBe('2 new exceptions: add the "New exceptions approved" box to the Checklist');
    const open = prCoverage(input({ mine, before: base, exceptions, body: '- [ ] **You:** New exceptions approved' }));
    expect(open?.blocked).toContain('tick "New exceptions approved"');
    const ticked = prCoverage(
      input({ mine, before: base, exceptions, body: '- [x] **You:** New exceptions approved' }),
    );
    expect(ticked?.blocked).toBeNull();
  });

  it('fails loudly when GitHub fails for a reason other than a missing file', () => {
    const i = input({ mine: shots(['/']), before: shots(['/']) });
    expect(() =>
      prCoverage({
        ...i,
        api: (method, route) => {
          if (route.includes('/contents/')) throw new Error('gh: HTTP 502');
          return i.api(method, route);
        },
      }),
    ).toThrow('502');
  });

  it('holds motion added in src without a GIF, even with nothing new in the crawl', () => {
    const c = prCoverage(
      input({
        mine: shots(['/']),
        before: shots(['/']),
        files: [{ filename: 'src/Sheet.tsx', status: 'modified', patch: '+animate-spin' }],
      }),
    );
    expect(c?.blocked).toContain('motion added in src/Sheet.tsx has no GIF');
  });
});

describe('prCoverage, on a scenario whose change may be comments alone', () => {
  const file = 'scripts/gif-scenarios/a.ts';
  /** A PR that adds a screen and changes one scenario, `before` to `after`. */
  const ask = (before: string | undefined, after: string | undefined) => {
    const given = input({
      mine: shots(['/', '/a', '/new']),
      before: shots(['/', '/a']),
      files: [{ filename: file, status: 'modified' }],
    });
    const api = (method: string, route: string) => {
      if (!route.includes(`/contents/${file}`)) return given.api(method, route);
      const text = route.endsWith('?ref=b') ? before : after;
      if (text === undefined) throw NOT_FOUND;
      return b64(text);
    };
    return JSON.stringify(prCoverage({ ...given, api }));
  };
  const changed = ask('export default 1;\n', 'export default 2;\n');

  it('does not count one', () => {
    expect(ask('// long\nexport default 1;\n', '// short\nexport default 1;\n')).not.toBe(changed);
  });

  it('counts one it cannot read on either side', () => {
    expect(ask(undefined, 'export default 1;\n')).toBe(changed);
    expect(ask('export default 1;\n', undefined)).toBe(changed);
    expect(ask(undefined, undefined)).toBe(changed);
  });
});

describe('prAsks, what each owner box would be for', () => {
  const screens = { mine: shots(['/', '/new']), before: shots(['/']) };
  const exception = { exceptions: { '/x': 'r' } };

  it('offers the exceptions box for a new exception or a new handwritten shot, and for both', () => {
    const same = { mine: shots(['/']), before: shots(['/']) };
    const byHand = { mine: shots(['/'], ['hand']), before: shots(['/']) };
    expect(prAsks(input(same)).exceptions).toBe(false);
    expect(prAsks(input(byHand)).exceptions).toBe(true);
    const added = { head: exception, base: { exceptions: {} } };
    expect(prAsks(input({ ...same, exceptions: added })).exceptions).toBe(true);
    expect(prAsks(input({ ...byHand, exceptions: added })).exceptions).toBe(true);
  });

  it('keeps offering the GIF waiver once it is ticked, and not where no GIF is missing', () => {
    const note = 'tick only if new: /new needs none';
    expect(prAsks(input(screens)).gif).toBe(note);
    expect(prAsks(input({ ...screens, body: '- [x] **You:** No GIF needed: why' })).gif).toBe(note);
    expect(prAsks(input({ mine: shots(['/']), before: shots(['/']) })).gif).toBeNull();
  });

  it('keeps a screen name from the PR to one line of plain text', () => {
    const odd = { mine: shots(['/', '/a  <`b`>']), before: shots(['/']) };
    expect(prAsks(input(odd)).gif).toBe('tick only if new: /a b  needs none');
  });
});
