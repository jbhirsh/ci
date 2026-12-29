// A face tipped back in 3D, as a drum's rows are, is drawn in perspective. Its gaps, contrast
// and cover are not the layout's, so nothing on it is measured. In real WebKit.
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit } from 'playwright';
import { describe, expect, it } from 'vitest';
import { sharedCapture } from './test-capture.ts';

const read = sharedCapture();
const hasBrowser = (() => {
  try {
    return existsSync(webkit.executablePath());
  } catch {
    return false;
  }
})();

const measured = async (transform: string) => {
  const f = path.join(mkdtempSync(path.join(tmpdir(), 'tipped-')), 'index.html');
  writeFileSync(
    f,
    `<!doctype html><html lang="en"><meta charset="utf-8"><title>t</title><body style="margin:0;font:14px/1.2 system-ui;background:#fff;color:#000"><main><h1 style="font-size:20px;margin:8px">Rules</h1><div style="perspective:600px"><div style="transform-style:preserve-3d"><p style="margin:40px 8px;transform:${transform}">The goal of the game</p></div></div></main>`,
  );
  const { screen } = await read(`file://${f}`, { height: 300, fits: true });
  return screen.items.find((i) => i.label === '"The goal of the game"');
};

describe.skipIf(!hasBrowser)('a face tipped in 3D, in a real browser', () => {
  it.each(['rotateX(40deg) translateZ(20px)', 'rotateX(-20deg)', 'rotateY(35deg)'])(
    'leaves out words turned %s',
    async (transform) => {
      expect(await measured(transform)).toBeUndefined();
    },
  );

  it.each(['none', 'translateZ(20px)', 'rotateX(0deg) translateZ(20px)', 'rotate(8deg)', 'rotateX(360deg)'])(
    'measures words placed %s',
    async (transform) => {
      expect(await measured(transform)).toBeDefined();
    },
  );
});
