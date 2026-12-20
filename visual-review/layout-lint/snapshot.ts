// A real page, frozen as one html file (ci#250): the mocks' starting point. A mock is made by
// opening the running app, taking its html as it is in the state under review (the steps), and
// editing that html, never by drawing a page that only looks like the app. The file keeps the
// page's own styles (every stylesheet's rules inlined, no scripts), so it paints as the page did
// and can be opened from disk; pictures and fonts still load from the app's address (`<base>`).

import { launch, type Step } from './capture.ts';

/** The page's html, as an expression the browser runs. */
export const FREEZE = `(async () => {
  const root = document.documentElement.cloneNode(true);
  let css = '';
  for (const sheet of document.styleSheets) {
    try { css += [...sheet.cssRules].map((r) => r.cssText).join('\\n'); } catch { /* another origin: its link stays */ }
  }
  // a font is fetched from the app's own address, which a page opened from disk may not do (no CORS): it goes in as data
  const fonts = [...new Set([...css.matchAll(/url\\((['"]?)([^)'"]+\\.(?:woff2?|ttf|otf))\\1\\)/g)].map((m) => m[2]))];
  for (const f of fonts) {
    const bytes = new Uint8Array(await (await fetch(new URL(f, location.href))).arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
    css = css.split(f).join('data:font/woff2;base64,' + btoa(bin));
  }
  root.querySelectorAll('script,noscript,style,link[rel=stylesheet],link[rel=modulepreload],link[rel=preload]').forEach((e) => e.remove());
  const head = root.querySelector('head');
  const base = document.createElement('base');
  base.href = location.origin + '/';
  head.prepend(base);
  const style = document.createElement('style');
  style.setAttribute('data-snapshot', '');
  style.textContent = css;
  head.append(style);
  return '<!doctype html>' + root.outerHTML;
})()`;

/**
 * Opens `url`, runs the steps to reach the state, and returns the page's html frozen as it is.
 *
 * @param url the running app
 * @param steps how to reach the state under review
 * @param width the viewport's width, so media queries answer as they do on the screen
 * @param height the viewport's height
 */
export async function snapshot(
  url: string,
  steps: readonly Step[] = [],
  width = 402,
  height = 874,
): Promise<string> {
  const browser = await launch();
  try {
    const page = await browser.newPage({
      viewport: { width, height },
      deviceScaleFactor: 1,
      colorScheme: 'dark',
    });
    await page.goto(url);
    for (const s of steps) {
      if ('click' in s) await page.click(s.click);
      else if ('fill' in s) await page.fill(s.fill[0], s.fill[1]);
      else if ('press' in s) await page.keyboard.press(s.press);
      else if ('goto' in s) await page.goto(s.goto);
      else if ('scroll' in s) await page.evaluate(`window.scrollTo(0, ${s.scroll})`);
      else if ('slice' in s) await page.evaluate(`window.scrollTo(0, ${s.slice})`);
      else if ('run' in s) await page.evaluate(s.run);
      else await page.locator(s.wait).waitFor();
    }
    // an app that has not drawn yet freezes as an empty shell, which then measures nothing: add a wait step
    const drawn = await page.evaluate<boolean>('document.body.innerText.trim().length > 0');
    if (!drawn)
      throw new Error(
        `${url} has drawn nothing yet: add a wait step ({"wait": "<a selector the page shows once drawn>"}) so the snapshot is not an empty shell`,
      );
    return await page.evaluate<string>(FREEZE);
  } finally {
    await browser.close();
  }
}
