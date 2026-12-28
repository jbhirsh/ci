import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

describe('formatSettings', () => {
  // Vitest's import adds a CommonJS module's exports to the namespace; the Node the sync runs doesn't.
  it('loads Prettier under plain Node, as the sync runs it', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'app-'));
    mkdirSync(path.join(root, 'node_modules'));
    symlinkSync(
      fileURLToPath(new URL('../node_modules/prettier', import.meta.url)),
      path.join(root, 'node_modules', 'prettier'),
    );
    writeFileSync(path.join(root, 'package.json'), '{}');
    const script = `
      const { formatSettings } = await import(${JSON.stringify(new URL('./companion.ts', import.meta.url).href)});
      process.stdout.write(await formatSettings('{"a":1}', ${JSON.stringify(root)}));
    `;
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });
    expect(out).toBe('{ "a": 1 }\n');
  });
});
