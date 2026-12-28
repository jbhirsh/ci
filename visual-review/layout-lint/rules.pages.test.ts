// One real page per rule, with pieces to flag and pieces to leave (ci#250). Pages settle disputed
// or missed findings, no judgment calls. Skipped without WebKit.
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit } from 'playwright';
import { describe, expect, it } from 'vitest';
import { lint } from './rules.ts';
import { oneRule, readsInk, sharedCapture } from './test-capture.ts';

const read = sharedCapture();
const hasBrowser = (() => {
  try {
    return existsSync(webkit.executablePath());
  } catch {
    return false;
  }
})();

const measure = async (body: string, width = 402, ink = false) => {
  const f = path.join(mkdtempSync(path.join(tmpdir(), 'rp-')), 'index.html');
  writeFileSync(
    f,
    `<!doctype html><meta charset="utf-8"><body style="margin:0;font:14px system-ui;background:#000;color:#fff">${body}`,
  );
  return (await read(`file://${f}`, { width, height: 340, fits: true, ink })).screen;
};
const findings = async (body: string, rule: string, width?: number) => {
  const screen = await measure(body, width, readsInk(rule));
  return readsInk(rule) ? lint(screen).filter((f) => f.rule === rule) : oneRule(screen, rule);
};
const found = async (body: string, rule: string, width?: number) =>
  (await findings(body, rule, width)).map((f) => f.item);

/** A keypad: digits, a wide 0 and icon keys, as big as `del` and `zero` say. */
const keypad = (del = '', zero = 'grid-column:span 3') => {
  const key = (words: string, style = '') =>
    `<button style="padding:0;border:0;border-radius:8px;background:#222;color:#fff;font:500 22px system-ui;min-height:48px;${style}">${words}</button>`;
  const icon = '<svg width="24" height="24"><circle cx="12" cy="12" r="10" fill="#fff"/></svg>';
  return `<div style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin:20px;width:320px">${[1, 2, 3].map((n) => key(`${n}`)).join('')}${key(icon, del)}${key('0', zero)}${key(icon)}</div>`;
};
/** A table that scrolls both ways under its heading and its names column, scrolled so both hide a square. */
const pinned = (scrolls = 'auto') =>
  `<div id="t" style="margin:20px;width:260px;height:200px;overflow:${scrolls}"><table style="border-spacing:0;width:700px;table-layout:fixed"><thead><tr>${['', 'Ann', 'Bob', 'Cat', 'Dan', 'Eve', 'Fay'].map((n, i) => `<th style="position:sticky;top:0;${i ? '' : 'left:0;z-index:3;'}${i ? 'z-index:2;' : ''}height:44px;padding:0;background:#000">${n}</th>`).join('')}</tr></thead><tbody>${['Wood', 'Clay', 'Iron', 'Wool', 'Corn', 'Rice', 'Salt'].map((n) => `<tr><th style="position:sticky;left:0;z-index:1;height:44px;padding:0;background:#000;text-align:left">${n}</th>${'<td style="padding:0"><button style="width:100px;height:44px;padding:0;border:0;background:none;color:#fff">12</button></td>'.repeat(6)}</tr>`).join('')}</tbody></table></div><script>const t=document.getElementById('t');t.scrollTop=66;t.scrollLeft=70</script>`;

/** Three buttons in a row that scrolls sideways, beside a fourth the row's hidden end runs under. */
const cutRow = (scrolls: string) =>
  `<div style="display:flex;margin:20px"><div style="width:250px;height:44px;flex:none;overflow-x:${scrolls};white-space:nowrap">${['One', 'Two', 'Three'].map((n) => `<button style="width:90px;height:44px;padding:0;border:0;background:#222;color:#fff">${n}</button>`).join('')}</div><button style="width:120px;height:36px;padding:0;border:0;background:#444;color:#fff">Go</button></div>`;

type Piece = { name: string; html: string; width?: number };
/** Each rule: pieces that must be flagged, and pieces that must not. */
const PAGES: Record<string, { bad: Piece[]; good: Piece[] }> = {
  centred: {
    bad: [
      {
        name: 'a label 4px low in its button',
        html: '<button style="display:flex;justify-content:center;align-items:center;width:200px;height:44px;margin:20px;padding:0;border:0;background:#222;color:#fff"><span style="position:relative;top:4px">Save</span></button>',
      },
    ],
    good: [
      {
        name: 'a label centred in its button',
        html: '<button style="display:flex;justify-content:center;align-items:center;width:200px;height:44px;margin:20px;padding:0;border:0;background:#222;color:#fff"><span>Save</span></button>',
      },
      {
        name: 'a left label in a space-between button',
        html: '<button style="display:flex;justify-content:space-between;width:300px;height:44px;margin:20px;padding:0 12px;border:0;background:#222;color:#fff"><span>Hot potato</span><span>›</span></button>',
      },
    ],
  },
  'same-size': {
    bad: [
      {
        name: 'a keypad whose 0 falls short of the squares it spans',
        html: keypad('', 'grid-column:span 3;width:200px'),
      },
      {
        name: 'a keypad whose full-width 0 falls short of its row',
        html: keypad('', 'grid-column:1 / -1;width:200px'),
      },
      {
        name: 'a 32px Start beside a 28px icon Reset',
        html: '<div style="display:flex;gap:8px;margin:20px;align-items:center"><button style="padding:0 12px;height:32px">Start</button><button style="width:28px;height:28px;padding:0"><svg width="14" height="14"><circle cx="7" cy="7" r="6" fill="#fff"/></svg></button></div>',
      },
      {
        name: 'two icons side by side, 16px and 20px',
        html: '<div style="display:flex;gap:8px;margin:20px"><svg width="16" height="16"><circle cx="8" cy="8" r="7" fill="#fff"/></svg><svg width="20" height="20"><circle cx="10" cy="10" r="9" fill="#fff"/></svg></div>',
      },
      {
        name: 'three tabs, one bolder, with none of them the current one',
        html: '<nav style="display:flex;gap:8px;margin:20px"><a href="#Places" style="display:flex;align-items:center;justify-content:center;width:80px;height:44px;background:#222;color:#fff;text-decoration:none;font-weight:400">Places</a><a href="#Map" style="display:flex;align-items:center;justify-content:center;width:80px;height:44px;background:#222;color:#fff;text-decoration:none;font-weight:600">Map</a><a href="#Trips" style="display:flex;align-items:center;justify-content:center;width:80px;height:44px;background:#222;color:#fff;text-decoration:none;font-weight:400">Trips</a></nav>',
      },
      {
        name: 'two chips in a row, one 6px wider',
        html: '<div style="display:flex;gap:8px;margin:20px"><button data-lint-key="chip" style="width:80px;height:32px">One</button><button data-lint-key="chip" style="width:86px;height:32px">Two</button></div>',
      },
    ],
    good: [
      {
        name: 'a keypad whose 0 is three keys wide',
        html: keypad(),
      },
      {
        name: 'a keypad whose 0 runs from the first line to the last',
        html: keypad('', 'grid-column:1 / -1'),
      },
      {
        name: 'a keypad whose 0 runs back from the last line but one',
        html: keypad('', 'grid-column:-2 / 1'),
      },
      {
        name: 'a tab bar whose current tab is bolder than the rest',
        html: '<nav style="display:flex;gap:8px;margin:20px"><a href="#Places" style="display:flex;align-items:center;justify-content:center;width:80px;height:44px;background:#222;color:#fff;text-decoration:none;font-weight:400">Places</a><a href="#Map" aria-current="page" style="display:flex;align-items:center;justify-content:center;width:80px;height:44px;background:#222;color:#fff;text-decoration:none;font-weight:600">Map</a><a href="#Trips" style="display:flex;align-items:center;justify-content:center;width:80px;height:44px;background:#222;color:#fff;text-decoration:none;font-weight:400">Trips</a></nav>',
      },
      {
        name: 'grey skeleton lines of different lengths in one frame',
        html: '<div style="margin:20px;width:126px;background:#222;padding:4px 0"><div style="height:5px;width:90%;margin:6px 0;background:#888"></div><div style="height:5px;width:70%;margin:6px 0;background:#888"></div><div style="height:5px;width:95%;margin:6px 0;background:#888"></div><div style="height:5px;width:60%;margin:6px 0;background:#888"></div></div>',
      },
      {
        name: 'a 44px text field beside a 28px icon button',
        html: '<div style="display:flex;gap:8px;margin:20px;align-items:center"><textarea aria-label="Title" style="flex:1;height:44px;padding:0;border:1px solid #888;background:#111;color:#fff"></textarea><button aria-label="Look up" style="width:28px;height:28px;padding:0"><svg width="14" height="14"><circle cx="7" cy="7" r="6" fill="#fff"/></svg></button></div>',
      },
      {
        name: 'a leading icon and a smaller chevron at the far end of a row',
        html: '<div style="display:flex;align-items:center;gap:8px;margin:20px;width:300px"><svg width="20" height="20"><circle cx="10" cy="10" r="9" fill="#fff"/></svg><span style="flex:1">Arrives</span><svg width="16" height="16"><circle cx="8" cy="8" r="7" fill="#fff"/></svg></div>',
      },
      {
        name: 'two chips of one size',
        html: '<div style="display:flex;gap:8px;margin:20px"><button style="width:80px;height:32px">One</button><button style="width:80px;height:32px">Two</button></div>',
      },
    ],
  },
  'same-edges': {
    bad: [
      {
        name: 'a left-aligned column with one button 11px in',
        html: '<div style="padding:20px"><button style="display:block;width:100px;height:44px;margin:0 0 16px 0">A</button><button style="display:block;width:100px;height:44px;margin:0 0 16px 0">B</button><button style="display:block;width:100px;height:44px;margin:0 0 0 11px">C</button></div>',
      },
    ],
    good: [
      {
        name: 'a centred column of buttons of different widths',
        html: '<div style="display:flex;flex-direction:column;align-items:center;gap:16px;padding:20px"><button style="width:200px;height:44px">A</button><button style="width:120px;height:44px">B</button><button style="width:160px;height:44px">C</button></div>',
      },
      {
        name: 'a right-aligned column',
        html: '<div style="display:flex;flex-direction:column;align-items:flex-end;gap:16px;padding:20px"><button style="width:100px;height:44px">A</button><button style="width:150px;height:44px">B</button><button style="width:200px;height:44px">C</button></div>',
      },
    ],
  },
  'same-gaps': {
    bad: [
      {
        name: 'buttons 8px, 8px and 40px apart',
        html: '<div style="padding:20px"><button style="display:block;width:100px;height:40px;margin-bottom:8px">A</button><button style="display:block;width:100px;height:40px;margin-bottom:8px">B</button><button style="display:block;width:100px;height:40px;margin-bottom:8px">C</button><button style="display:block;width:100px;height:40px;margin-top:40px">D</button></div>',
      },
    ],
    good: [
      {
        name: 'a paragraph between two buttons does not make an uneven gap',
        html: '<div style="padding:20px"><button style="display:block;width:100px;height:40px;margin-bottom:8px">A</button><button style="display:block;width:100px;height:40px;margin-bottom:60px">B</button><p style="margin:0 0 60px;height:40px">Some words between</p><button style="display:block;width:100px;height:40px">C</button></div>',
      },
    ],
  },
  'text-sizes': {
    bad: [
      {
        name: 'seven different text sizes',
        html: [11, 12, 13, 15, 17, 19, 21]
          .map((n) => `<p style="margin:4px 20px;font-size:${n}px">Size ${n}</p>`)
          .join(''),
      },
    ],
    good: [
      {
        name: 'five sizes pass, with a warning that four reads better on a phone',
        html: [12, 14, 17, 22, 28].map((n) => `<p style="margin:4px 20px;font-size:${n}px">Size ${n}</p>`).join(''),
      },
      {
        name: 'three sizes',
        html: [12, 14, 20].map((n) => `<p style="margin:4px 20px;font-size:${n}px">Size ${n}</p>`).join(''),
      },
    ],
  },
  'tap-area': {
    bad: [
      {
        name: 'a 30px button on a phone',
        html: '<button style="margin:20px;width:30px;height:30px">x</button>',
      },
    ],
    good: [
      {
        name: 'a 30px button with a 44px tap area around it',
        html: '<button style="position:relative;margin:20px;width:30px;height:30px;border:0;padding:0">x<span style="position:absolute;inset:-7px"></span></button>',
      },
      {
        name: 'a 44px button',
        html: '<button style="margin:20px;width:44px;height:44px">x</button>',
      },
    ],
  },
  'on-screen': {
    bad: [
      {
        name: 'a button 40px past the right edge',
        html: '<button style="position:absolute;left:340px;top:20px;width:100px;height:44px">Wide</button>',
      },
    ],
    good: [
      {
        name: 'a button inside a scroller that runs on',
        html: '<div style="overflow-x:auto;white-space:nowrap;width:402px"><button style="width:300px;height:44px">One</button><button style="width:300px;height:44px">Two</button></div>',
      },
    ],
  },
  padded: {
    bad: [
      {
        name: 'a box of words with 10px above and 22px below',
        html: '<div style="margin:20px;width:300px;padding:10px 14px 22px;border-radius:14px;background:#333;font:14px/20px -apple-system,system-ui,sans-serif"><b style="display:block;font-size:15px;line-height:22px">Warnings</b><span>One line of words under it</span></div>',
      },
      {
        name: 'a card whose words sit hard against its left edge',
        html: '<div style="margin:20px;display:flex;gap:8px;height:30px;align-items:center;background:#333;border-radius:10px;width:120px;padding:0 40px 0 2px"><span>One</span><span>Two</span></div>',
      },
    ],
    good: [
      {
        name: "a panel a set height makes taller than its words: the room below is the layout's",
        html: '<div style="margin:20px;width:300px;height:200px;padding:12px 14px;border-radius:14px;background:#333;font:14px/20px -apple-system,system-ui,sans-serif"><b style="display:block;font-size:15px;line-height:22px">Warnings</b><span>One line of words under it</span></div>',
      },
      {
        name: 'a box of words with the same room from its capitals to its top and from its baseline to its bottom (12px above, 13px below)',
        html: '<div style="margin:20px;width:300px;padding:12px 14px 13px;border-radius:14px;background:#333;font:14px/20px &quot;Liberation Sans&quot;,sans-serif"><b style="display:block;font-size:15px;line-height:22px">Warnings</b><span>One line of words under it</span></div>',
      },
      {
        name: 'a card with even room',
        html: '<div style="margin:20px;display:flex;gap:8px;height:30px;align-items:center;background:#333;border-radius:10px;width:120px;padding:0 12px"><span>One</span><span>Two</span></div>',
      },
    ],
  },
  'icon-size': {
    bad: [
      {
        name: 'a 40px icon beside 14px words',
        html: '<div style="display:flex;align-items:center;gap:8px;margin:20px"><svg width="40" height="40"><circle cx="20" cy="20" r="18" fill="#fff"/></svg><span>Players</span></div>',
      },
    ],
    good: [
      {
        name: 'a stepper: a 16px icon in a 28px button beside a 36px number',
        html: '<div style="display:flex;align-items:center;gap:8px;margin:20px"><button aria-label="Less" style="width:28px;height:28px;padding:0;border:0;border-radius:14px;background:#333"><svg width="16" height="16"><circle cx="8" cy="8" r="7" fill="#fff"/></svg></button><output style="font-size:36px">3</output></div>',
      },
      {
        name: 'a 16px icon beside 14px words',
        html: '<div style="display:flex;align-items:center;gap:8px;margin:20px"><svg width="16" height="16"><circle cx="8" cy="8" r="7" fill="#fff"/></svg><span>Players</span></div>',
      },
    ],
  },
  'big-control': {
    bad: [
      {
        name: 'a keypad icon key smaller than the digits, and still too big for an icon button',
        html: keypad('width:44px'),
      },
      {
        name: 'an icon button drawn 44px',
        html: '<button style="margin:20px;width:44px;height:44px"><svg width="20" height="20"><circle cx="10" cy="10" r="8" fill="#fff"/></svg></button>',
      },
    ],
    good: [
      {
        name: 'a keypad icon key as big as the digits',
        html: keypad(),
      },
      {
        name: 'a transparent tap-area button 86px square over a small icon',
        html: '<button aria-label="Open" style="margin:20px;width:86px;height:86px;background:transparent;border:0;padding:0"><svg width="20" height="20"><circle cx="10" cy="10" r="8" fill="#fff"/></svg></button>',
      },
      {
        name: 'a button with words, 44px tall',
        html: '<button style="margin:20px;width:120px;height:44px">Save game</button>',
      },
      {
        name: 'a picture button (a cover)',
        html: '<button style="margin:20px;width:86px;height:86px;padding:0"><img alt="" width="86" height="86" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="></button>',
      },
    ],
  },
  'text-clipped': {
    bad: [
      {
        name: 'a long title cut with an ellipsis',
        html: '<div style="margin:20px;width:80px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">A very long game title indeed</div>',
      },
      {
        name: 'a button label cut with an ellipsis, as a chip on the review page was',
        html: '<button style="margin:20px;width:140px;height:44px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">60 min: show games up to 60 minutes</button>',
      },
    ],
    good: [
      {
        name: 'a short title that fits',
        html: '<div style="margin:20px;width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">Catan</div>',
      },
      {
        name: 'a long button label that wraps and is shown in full',
        html: '<button style="margin:20px;width:140px;min-height:44px;line-height:20px">60 min: show games up to 60 minutes</button>',
      },
    ],
  },
  buried: {
    bad: [
      {
        name: 'a table scrolled under its pinned heading and names, in a box no reader can scroll',
        html: pinned('hidden'),
      },
      {
        name: 'a picture under a transparent tap-area button whose small badge in the corner is drawn over it',
        html: '<div style="position:relative;margin:20px;width:86px;height:86px"><img alt="" width="86" height="86" style="display:block" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="><button aria-label="Open" style="position:absolute;inset:0;background:transparent;border:0;padding:0"><span style="position:absolute;right:4px;bottom:4px;width:24px;height:24px;background:#036;border-radius:12px"><svg width="14" height="14"><circle cx="7" cy="7" r="6" fill="#fff"/></svg></span></button></div>',
      },
      {
        name: 'a button under a bar',
        html: '<button style="position:absolute;top:100px;left:20px;width:100px;height:40px">Hidden</button><div style="position:fixed;left:0;right:0;top:80px;height:100px;background:#444"></div>',
      },
    ],
    good: [
      {
        name: 'a table scrolled under its pinned heading and names',
        html: pinned(),
      },
      {
        name: 'the same table in a frame that hides its overflow, which scrolling to a square moves',
        html: `<div id="frame" style="height:230px;overflow:hidden">${pinned()}<div style="height:400px"></div></div><script>document.getElementById('frame').scrollTop=15</script>`,
      },
      {
        name: 'a button under an open dropdown that is a radiogroup with a shadow',
        html: '<button style="position:absolute;top:100px;left:20px;width:100px;height:44px">Below</button><div role="radiogroup" aria-label="Length" style="position:absolute;top:90px;left:10px;width:200px;height:80px;background:#444;box-shadow:0 4px 12px #000;z-index:5"><div role="radio" aria-checked="true">Short</div></div>',
      },
      {
        name: 'cards of a bottom sheet clipped away at its peek, above a tab bar',
        html: '<section style="position:fixed;left:0;right:0;bottom:60px;height:70px;overflow:clip;background:#222"><div style="height:60px">Header</div><div style="overflow-y:auto;height:0"><button style="display:block;width:120px;height:44px">Card one</button><button style="display:block;width:120px;height:44px">Card two</button></div></section><nav style="position:fixed;left:0;right:0;bottom:0;height:60px;background:#444"></nav>',
      },
      {
        name: 'a button under an open menu',
        html: '<button style="position:absolute;top:100px;left:20px;width:100px;height:44px">Below</button><div role="menu" style="position:absolute;top:90px;left:10px;width:200px;height:80px;background:#444"><div role="menuitem">Short</div></div>',
      },
      {
        name: 'a picture under a transparent tap-area button',
        html: '<div style="position:relative;margin:20px;width:86px;height:86px"><img alt="" width="86" height="86" style="display:block" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="><button aria-label="Open" style="position:absolute;inset:0;background:transparent;border:0;padding:0"></button></div>',
      },
      {
        name: 'words under an invisible date input (opacity 0)',
        html: '<div style="position:relative;margin:20px;height:44px"><span style="line-height:44px">Arrives</span><input type="date" aria-label="Arrives" style="position:absolute;inset:0;opacity:0;width:100%"></div>',
      },
      {
        name: 'a button under a bar that lets taps through (pointer-events:none)',
        html: '<button style="position:absolute;top:100px;left:20px;width:100px;height:40px">Visible</button><div style="position:fixed;left:0;right:0;top:80px;height:100px;background:transparent;pointer-events:none"></div>',
      },
    ],
  },
  contrast: {
    bad: [
      {
        name: 'dark grey words on black',
        html: '<p style="margin:20px;color:#444">Hard to read</p>',
      },
    ],
    good: [
      {
        name: 'white words on black',
        html: '<p style="margin:20px;color:#fff">Easy to read</p>',
      },
    ],
  },
  overlapping: {
    bad: [
      {
        name: 'a row too wide for its box, drawn over the button beside it',
        html: cutRow('visible'),
      },
      {
        name: 'two buttons drawn over each other',
        html: '<button style="position:absolute;left:20px;top:20px;width:100px;height:44px">One</button><button style="position:absolute;left:80px;top:30px;width:100px;height:44px">Two</button>',
      },
    ],
    good: [
      {
        name: 'a row that scrolls sideways, whose hidden end reaches under a button beside it',
        html: cutRow('auto'),
      },
      {
        name: 'a table scrolled under its pinned heading and names',
        html: pinned(),
      },
      {
        name: 'an emphasised word inside a heading',
        html: '<h1 style="margin:20px;font-size:20px">Our <em>Game</em> Room</h1>',
      },
      {
        name: 'two buttons side by side',
        html: '<button style="position:absolute;left:20px;top:20px;width:100px;height:44px">One</button><button style="position:absolute;left:140px;top:20px;width:100px;height:44px">Two</button>',
      },
    ],
  },
  'label-field': {
    bad: [
      {
        name: 'a bordered box far wider than its value',
        html: '<div style="display:flex;gap:8px;margin:20px;align-items:center"><span>Players</span><div style="border:1px solid #888;border-radius:8px;width:100px;height:24px;padding:0 4px"><span style="font-size:14px">3</span></div></div>',
      },
    ],
    good: [
      {
        name: 'a filled badge round a number',
        html: '<div style="display:flex;gap:8px;margin:20px;align-items:center"><span>Messages</span><div style="background:#0064ff;border-radius:12px;width:40px;height:24px;display:flex;align-items:center;justify-content:center"><span>3</span></div></div>',
      },
    ],
  },
  'hidden-part': {
    bad: [
      {
        name: 'a button half outside an overflow:hidden card',
        html: '<div style="margin:20px;width:100px;height:60px;overflow:hidden;position:relative;background:#222"><button style="position:absolute;left:60px;top:10px;width:80px;height:40px">Cut</button></div>',
      },
    ],
    good: [
      {
        name: 'a button inside its card',
        html: '<div style="margin:20px;width:200px;height:60px;overflow:hidden;position:relative;background:#222"><button style="position:absolute;left:60px;top:10px;width:80px;height:40px">Whole</button></div>',
      },
    ],
  },
  aligned: {
    bad: [
      {
        name: 'one word of a centring row 3px low',
        html: '<div style="display:flex;align-items:center;gap:20px;margin:20px;height:44px;background:#333;border-radius:8px;padding:0 12px"><span>ALPHA</span><span style="position:relative;top:3px">BETA</span><span>GAMMA</span></div>',
      },
    ],
    good: [
      {
        name: 'a centring row on one line',
        html: '<div style="display:flex;align-items:center;gap:20px;margin:20px;height:44px;background:#333;border-radius:8px;padding:0 12px"><span>ALPHA</span><span>BETA</span><span>GAMMA</span></div>',
      },
    ],
  },
  'between-neighbours': {
    bad: [
      {
        name: 'the last link of a row further off than the rest',
        html: '<div style="display:flex;margin:20px"><a href="#a">road</a><a href="#b" style="margin-left:12px">road</a><a href="#c" style="margin-left:12px">road</a><a href="#d" style="margin-left:40px">road</a></div>',
      },
      {
        name: 'an icon 4px from the word on its left and 20px from the one on its right',
        html: '<div style="display:flex;align-items:center;margin:20px"><span>Left</span><svg style="margin:0 20px 0 4px" width="16" height="16"><circle cx="8" cy="8" r="7" fill="#fff"/></svg><span>Right</span></div>',
      },
    ],
    good: [
      {
        name: 'the links of a sentence, with other words between them',
        html: '<p style="margin:20px;width:900px">Take <a href="#a">road</a>, <a href="#b">road</a>, <a href="#c">road</a> and then one <a href="#d">road</a>.</p>',
        width: 1000,
      },
      {
        name: 'an icon 8px from each word',
        html: '<div style="display:flex;align-items:center;margin:20px"><span>Left</span><svg style="margin:0 8px" width="16" height="16"><circle cx="8" cy="8" r="7" fill="#fff"/></svg><span>Right</span></div>',
      },
    ],
  },
};

describe.skipIf(!hasBrowser)('each rule on a real page', () => {
  for (const [rule, { bad, good }] of Object.entries(PAGES)) {
    describe(rule, () => {
      for (const p of bad)
        it(`flags ${p.name}`, async () => {
          expect((await found(p.html, rule, p.width)).length).toBeGreaterThan(0);
        });
      for (const p of good)
        it(`leaves alone ${p.name}`, async () => {
          // a warning (five text sizes) never fails the page
          const s = (await findings(p.html, rule, p.width)).filter((f) => f.severity !== 'warning');
          expect(s.map((f) => f.item)).toEqual([]);
        });
    });
  }
});

describe.skipIf(!hasBrowser)('what the page is doing is not what is judged', () => {
  const REEL =
    '<style>@keyframes reel{to{transform:translateX(-50%)}}</style><div style="overflow:hidden;width:402px"><div style="display:flex;width:1600px;animation:reel 20s linear infinite"><button style="width:30px;height:30px;margin:0 10px">a</button><button style="width:30px;height:30px;margin:0 10px">b</button></div></div>';
  it('leaves out a reel that scrolls for ever (its small buttons are not judged)', async () => {
    expect(await found(REEL, 'tap-area')).toEqual([]);
  });
  it('still judges the same buttons when nothing moves', async () => {
    expect((await found(REEL.replace('animation:reel 20s linear infinite', ''), 'tap-area')).length).toBeGreaterThan(0);
  });
  it('leaves out what sits in a closed details', async () => {
    expect(
      await found(
        '<details style="margin:20px"><summary style="height:44px">More</summary><button style="width:20px;height:20px">x</button></details>',
        'tap-area',
      ),
    ).toEqual([]);
  });
  it('leaves out a drawer parked off the screen with a transform', async () => {
    expect(
      await found(
        '<div style="position:fixed;top:0;left:0;width:300px;height:300px;transform:translateX(-100%)"><button style="width:100px;height:44px;margin:20px">In drawer</button></div>',
        'on-screen',
      ),
    ).toEqual([]);
  });
});

describe.skipIf(!hasBrowser)('what an open menu covers is not judged where it is drawn', () => {
  it('leaves out a small button the menu is drawn over (its tap area and centring read the menu)', async () => {
    const page =
      '<button style="position:absolute;top:100px;left:20px;width:100px;height:20px">Below</button><div role="radiogroup" aria-label="Length" style="position:absolute;top:90px;left:10px;width:200px;height:80px;background:#444;box-shadow:0 4px 12px #000;z-index:5"><div role="radio" aria-checked="true">Short</div></div>';
    const s = await measure(page, 402, true);
    expect(lint(s).filter((f) => f.severity === 'fix' && f.rule !== 'axe')).toEqual([]);
  });
});
