// snapshot: a running page frozen as one html file, the mocks' starting point (ci#250).

import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { snapshot } from './snapshot.ts';

const html = `<!doctype html><meta charset="utf-8">
<style>.big{font-size:30px}.hide{display:none}</style>
<script>window.ran = true</script>
<noscript>needs scripts</noscript>
<body>
  <button class="big" onclick="document.getElementById('out').textContent = 'clicked'">Go</button>
  <input aria-label="Name">
  <p id="out" class="big">waiting</p>
  <div id="late" class="hide">late</div>
</body>`;

const url = () => {
  const f = path.join(mkdtempSync(path.join(tmpdir(), 'snap-')), 'index.html');
  writeFileSync(f, html);
  return `file://${f}`;
};

describe('snapshot', () => {
  it('freezes the page with its own styles inlined, a base address, and no scripts', async () => {
    const out = await snapshot(url());
    expect(out.startsWith('<!doctype html>')).toBe(true);
    expect(out).toContain('<base href=');
    expect(out).toContain('data-snapshot');
    expect(out).toContain('.big');
    expect(out).not.toContain('window.ran');
    expect(out).not.toContain('needs scripts');
  });

  it('is the page in the state the steps reach', async () => {
    const out = await snapshot(url(), [
      { click: 'role=button[name=Go]' },
      { fill: ['role=textbox[name=Name]', 'Ada'] },
      { press: 'Tab' },
      { scroll: 0 },
      { slice: 0 },
      { run: "document.getElementById('late').classList.remove('hide')" },
      { wait: '#late' },
    ]);
    expect(out).toContain('clicked');
    expect(out).not.toContain('waiting');
  });

  it('scrolls to the offset a scroll or slice step names, and to nothing else', async () => {
    const f = path.join(mkdtempSync(path.join(tmpdir(), 'snap-')), 'tall.html');
    writeFileSync(
      f,
      `<!doctype html><body style="margin:0;height:5000px"><p id="y">0</p>
<script>addEventListener('scroll', () => { document.getElementById('y').textContent = 'y=' + Math.round(scrollY) })</script>`,
    );
    expect(await snapshot(`file://${f}`, [{ scroll: 300 }, { wait: 'text=y=300' }])).toContain(
      'y=300',
    );
    expect(await snapshot(`file://${f}`, [{ slice: 200 }, { wait: 'text=y=200' }])).toContain(
      'y=200',
    );
  });

  it('opens the page at the viewport it is given, in the dark scheme', async () => {
    const f = path.join(mkdtempSync(path.join(tmpdir(), 'snap-')), 'size.html');
    writeFileSync(
      f,
      `<!doctype html><body><p id="s"></p>
<script>document.getElementById('s').textContent = innerWidth + 'x' + innerHeight + ' ' + (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') + ' ' + devicePixelRatio</script>`,
    );
    expect(await snapshot(`file://${f}`, [], 500, 700)).toContain('500x700 dark 1');
    expect(await snapshot(`file://${f}`)).toContain('402x874 dark 1');
  });

  it('follows a goto step', async () => {
    const other = path.join(mkdtempSync(path.join(tmpdir(), 'snap-')), 'two.html');
    writeFileSync(other, '<!doctype html><body><p>second page</p>');
    const out = await snapshot(url(), [{ goto: `file://${other}` }]);
    expect(out).toContain('second page');
  });
});
