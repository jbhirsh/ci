// snapshot refuses a page that has drawn nothing yet (an app painting after a fetch). It doesn't write an
// empty shell.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { snapshot } from './snapshot.ts';
import { sharedLaunch } from './test-capture.ts';

// the page draws only when a step says so: nothing in the test depends on how long anything takes
const draw = { run: 'document.getElementById("root").textContent = "drawn"' };

// one browser for the file's pages: starting one each took as long as the test on it
const start = sharedLaunch();
const frozen = (url: string, steps: Parameters<typeof snapshot>[1] = [], width = 402, height = 874) =>
  snapshot(url, steps, width, height, start);

describe('snapshot of a page that has drawn nothing', () => {
  const empty = () => {
    const page = path.join(mkdtempSync(path.join(tmpdir(), 'snap-')), 'empty.html');
    writeFileSync(page, '<!doctype html><body><div id="root"></div>');
    return `file://${page}`;
  };

  it('refuses it', async () => {
    await expect(frozen(empty())).rejects.toThrow(/drawn nothing/);
  });

  it('takes it once a step waited for what the app draws', async () => {
    expect(await frozen(empty(), [draw, { wait: 'text=drawn' }])).toContain('drawn');
  });
});
