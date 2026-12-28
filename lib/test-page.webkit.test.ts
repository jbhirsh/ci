import { describe, expect, it } from 'vitest';
import { found, sharedPage, tap } from './test-page.ts';

const at = sharedPage({ width: 300, height: 200 });
const BUTTON = `<button aria-label="Add" onclick="document.title += 'a'">+</button>`;

describe('found', () => {
  it('reads each element in order, drawn or not', async () => {
    const page = await at();
    await page.setContent(
      '<p style="position:absolute;left:10px;top:20px;width:40px;height:30px;margin:0">One</p><p hidden>Two</p><p style="visibility:hidden">Three</p>',
    );
    expect(await found(page, 'p')).toMatchObject([
      { text: 'One', shown: true, label: null, x: 30, y: 35 },
      { text: 'Two', shown: false },
      { text: 'Three', shown: false },
    ]);
  });

  it('looks only inside a container that is drawn, after `:visible`', async () => {
    const page = await at();
    await page.setContent('<div hidden><b>no</b></div><div><b>yes</b><i><b>deep</b></i></div>');
    expect((await found(page, 'div:visible b')).map((f) => f.text)).toEqual(['yes', 'deep']);
    expect((await found(page, 'div:visible > b')).map((f) => f.text)).toEqual(['yes']);
    expect(await found(page, 'div:visible')).toHaveLength(1);
  });
});

describe('tap', () => {
  it('clicks the element asked for, below the screen too', async () => {
    const page = await at();
    await page.setContent(`<button onclick="document.title += 'x'">no</button><p style="height:900px"></p>${BUTTON}`);
    await tap(page, 'button', 1);
    expect(await page.title()).toBe('a');
  });

  it.each([
    ['a hidden element', '<button hidden>+</button>', 0],
    ['one that is not there', BUTTON, 1],
  ])('refuses %s', async (_, html, nth) => {
    const page = await at();
    await page.setContent(html);
    await expect(tap(page, 'button', nth)).rejects.toThrow(`nothing to tap: button, number ${nth + 1}`);
  });
});
