import { describe, expect, it } from 'vitest';
import { pageHtml } from './page.ts';
import type { PageState } from './page.ts';
import type { Row } from './report.ts';

const rowsOf = (): Row[] => [
  {
    n: 1,
    mark: 'fix',
    title: 'Save is <b>low</b>',
    detail: 'Exception? Why?',
    buildAt: { x: 1, y: 2, w: 3, h: 4 },
  },
  { n: 2, mark: 'deliberate', title: 'Art', detail: 'Deliberate: real art' },
  { n: 3, mark: 'matched', title: '9 other checks matched', detail: 'ok' },
];
const state = (name = 'normal'): PageState => ({
  name,
  mock: { file: `${name}-mock.png`, width: 402, height: 300 },
  build: { file: `${name}-build.png`, width: 402, height: 320 },
  rows: rowsOf(),
});
const html = pageHtml({ title: 'Edit game', states: [state()], lintOutput: 'out <x>' });

describe('pageHtml, a note', () => {
  it('marks a note blue, named Note, with no fix or not-fixing choice', () => {
    const note: Row = { n: 1, mark: 'note', title: 'Five sizes', detail: 'A note: nothing fails.' };
    const page = pageHtml({ title: 't', states: [{ ...state(), rows: [note] }], lintOutput: '' });
    expect(page).toContain('class="ic n" role="img" aria-label="Note"');
    expect(page).not.toContain('class="pick"');
  });
});

describe('pageHtml', () => {
  it('has the pictures side by side at their own aspect ratio', () => {
    expect(html).toContain('aspect-ratio:402/300');
    expect(html).toContain('aspect-ratio:402/320');
    expect(html).toContain('src="normal-mock.png"');
  });

  it('numbers each row like its pin data, and gives only fixable rows buttons', () => {
    expect(html).toContain('1. Save is');
    expect(html.match(/class="pick"/g)).toHaveLength(2);
    expect(html).toContain('name="normal.1"');
    expect(html).not.toContain('name="normal.3"');
  });

  it('marks each row red, yellow or green with a name for a screen reader', () => {
    expect(html).toContain('aria-label="Fix"');
    expect(html).toContain('aria-label="Deliberate"');
    expect(html).toContain('aria-label="Matched"');
  });

  it('escapes what a finding or the lint output says', () => {
    expect(html).toContain('Save is &lt;b&gt;low&lt;/b&gt;');
    expect(html).toContain('out &lt;x&gt;');
    expect(html).not.toContain('<b>low</b>');
  });

  it('keeps the row data as JSON that cannot close its own script tag', () => {
    const h = pageHtml({
      title: 't',
      states: [{ ...state(), rows: [{ ...rowsOf()[0], title: '</script><i>' }] }],
      lintOutput: '',
    });
    const json = /id="data">([\s\S]*?)<\/script>/.exec(h)?.[1] ?? '';
    expect(json).not.toContain('<');
    expect(JSON.parse(json).states[0].rows[0].title).toBe('</script><i>');
  });

  it('has a Done button, a Not fixing group, and no label the picture makes obvious', () => {
    expect(html).toContain('id="done"');
    expect(html).toContain('class="nf" hidden');
    expect(html).not.toMatch(/>\s*(phone|desktop|dark|light)\s*</i);
  });

  it('gives a state any name without it taking over the page: ids are prefixed', () => {
    const h = pageHtml({ title: 't', states: [state('done'), state('data')], lintOutput: '' });
    expect(h).toContain('id="state-done"');
    expect(h).toContain('id="state-data"');
    expect(h.match(/id="done"/g)).toHaveLength(1);
    expect(h.match(/id="data"/g)).toHaveLength(1);
  });

  it('keeps every picture at least 44px wide to tap and a whole-pixel size', () => {
    expect(html).toContain('width:44px;height:44px');
    expect(html).toContain('data-h="300"');
  });

  it('draws only the build when there is no mock', () => {
    const h = pageHtml({ title: 't', states: [{ ...state(), mock: undefined }], lintOutput: '' });
    expect(h).not.toContain('data-side="mock"');
    expect(h).toContain('data-side="build"');
  });
});
