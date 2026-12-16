// snapshot refuses a page that has drawn nothing yet (an app that paints after a fetch), rather than writing its empty shell.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { snapshot } from './snapshot.ts';

const later = {
  run: 'setTimeout(() => { document.getElementById("root").textContent = "drawn" }, 300)',
};

describe('snapshot of a page that has drawn nothing', () => {
  it('refuses it, and takes it once a step waited for what the app draws', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'snap-'));
    const page = path.join(dir, 'empty.html');
    writeFileSync(page, '<!doctype html><body><div id="root"></div>');
    await expect(snapshot(`file://${page}`, [later])).rejects.toThrow(/drawn nothing/);
    expect(await snapshot(`file://${page}`, [later, { wait: 'text=drawn' }])).toContain('drawn');
  });
});
