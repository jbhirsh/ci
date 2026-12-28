import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { scriptsUsed } from './scripts.ts';

const used = (files: Record<string, string>, from = Object.keys(files).filter((f) => !f.startsWith('scripts/'))) =>
  [...scriptsUsed(Object.keys(files), from, (file) => files[file])].sort();

describe('scriptsUsed', () => {
  it('follows imports into scripts/ and on from there, however they are named', () => {
    const files = {
      'tests/visual/a.spec.ts': "import { x } from '../../scripts/tiles.ts';\nimport y from `../../scripts/js.js`;",
      'tests/visual/b.jsx': "import './a.spec.ts';\nimport '../../scripts/lib/view.tsx';",
      'vite.config.ts': 'const z = await import("./scripts/bare");',
      'scripts/tiles.ts': "export { a } from './lib/deep.ts';",
      'scripts/lib/deep.ts': "import '../tiles.ts';",
      'scripts/lib/view.tsx': '',
      'scripts/js.ts': '',
      'scripts/bare/index.mjs': '',
      'scripts/unused.ts': "import './tiles.ts';",
    };
    expect(used(files)).toEqual([
      'scripts/bare/index.mjs',
      'scripts/js.ts',
      'scripts/lib/deep.ts',
      'scripts/lib/view.tsx',
      'scripts/tiles.ts',
    ]);
  });

  it('counts a file named from the root, and one that is no code', () => {
    const files = { 'e2e/a.ts': "read('scripts/data.json')", 'scripts/data.json': "'./b.ts'", 'scripts/b.ts': '' };
    expect(used(files)).toEqual(['scripts/data.json']);
  });

  it('counts a script that is run, by a test server, a build or the workflow', () => {
    const files = {
      'playwright.config.ts': "command: 'npm run build && node --flag scripts/serve.ts --port 1'",
      'package.json': JSON.stringify({
        scripts: { prebuild: 'node ./scripts/gen.ts', build: 'node scripts/b.ts', rebuild: 'node scripts/gif.ts' },
      }),
      '.github/workflows/shots.yml': '- run: node scripts/seed.ts',
      'old.yml.txt': 'node scripts/gif.ts',
      '.github/workflows/more.yaml': '- run: node scripts/more.ts',
      'scripts/serve.ts': '',
      'scripts/gen.ts': '',
      'scripts/b.ts': '',
      'scripts/gif.ts': '',
      'scripts/seed.ts': '',
      'scripts/more.ts': '',
    };
    expect(used(files)).toEqual([
      'scripts/b.ts',
      'scripts/gen.ts',
      'scripts/more.ts',
      'scripts/seed.ts',
      'scripts/serve.ts',
    ]);
    expect(used({ 'package.json': '{}', 'scripts/a.ts': '' })).toEqual([]);
  });

  it('passes over a mention in a comment, a glob and a file that is no code', () => {
    const files = {
      'vite.config.ts': "// see scripts/a.ts\ninclude: ['scripts/**/*.ts']",
      'notes.txt': "'./scripts/a.ts'",
      'scripts/a.ts': '',
      'scripts/a.tsv': '',
    };
    expect(used(files)).toEqual([]);
  });

  it('only ever answers scripts of the app, never the files it starts from', async () => {
    const name = fc.stringMatching(/^[a-c]{1,2}$/);
    const text = fc.array(name).map((names) => names.map((n) => `import './${n}.ts';`).join('\n'));
    await fc.assert(
      fc.property(fc.dictionary(name, text), (scripts) => {
        const files: Record<string, string> = { 'e2e.ts': "import './scripts/a.ts';" };
        for (const [n, body] of Object.entries(scripts)) files[`scripts/${n}.ts`] = body;
        const found = used(files);
        expect(found.every((file) => file in files && file.startsWith('scripts/'))).toBe(true);
        expect(found.includes('scripts/a.ts')).toBe('a' in scripts);
      }),
    );
  });
});
