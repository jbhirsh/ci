// The script the lint runs inside the page (ci#250), as text: instrumented code can't be sent into
// a browser (CLAUDE.md). Ink is read from the screenshot instead (capture.ts).

import { MEASURE_SCREEN } from './measure-screen.ts';
import { MEASURE_WALK } from './measure-walk.ts';
import { UNSEEN } from './unseen.ts';

const SETUP = String.raw`(() => {
  const unseen = ${UNSEEN};
  const SKIP = new Set(['SCRIPT', 'STYLE', 'HEAD', 'META', 'LINK', 'NOSCRIPT', 'TITLE', 'BR', 'PATH', 'CIRCLE', 'RECT', 'G', 'LINE', 'POLYLINE', 'POLYGON', 'USE', 'DEFS']);
  const CONTROL = 'button,a[href],input,select,textarea,summary,label,[role=button],[role=switch],[role=tab],[role=checkbox],[role=link],[role=menuitem]';
  const win = window;
  // A browser may answer a colour as oklab() or color(): paint it on a pixel to read it back as rgba, so every rule reads one format
  const pix = document.createElement('canvas'); pix.width = pix.height = 1;
  const pg = pix.getContext('2d', { willReadFrequently: true });
  const col = (c) => { if (!c || /^rgba?\(/.test(c) || c === 'transparent') return c; pg.clearRect(0, 0, 1, 1); pg.fillStyle = '#000'; pg.fillStyle = c; pg.fillRect(0, 0, 1, 1); const d = pg.getImageData(0, 0, 1, 1).data; return 'rgba(' + d[0] + ', ' + d[1] + ', ' + d[2] + ', ' + Math.round(d[3] / 2.55) / 100 + ')'; };
  const sx = win.scrollX, sy = win.scrollY;
  const items = [];
  const ids = new Map();
  const closedAway = (el) => { const d = el.parentElement && el.parentElement.closest('details:not([open])'); return !!d && !(el.tagName === 'SUMMARY' && el.parentElement === d) && !(el.closest('summary') && el.closest('summary').parentElement === d); };
  const visible = (el, cs, r) => cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0 && r.width > 0 && r.height > 0
    // a 1px by 1px piece is a screen-reader-only label (sr-only), kept off the picture on purpose
    && !(r.width <= 1 && r.height <= 1)
    // a closed <details> shows only its summary: WebKit still lays out the rest, under what follows it
    && !closedAway(el);
  // whether a box is as tall as what is in it: with a height, a minimum or a stretch of its own taken away, does it stay the same height? (a panel the layout stretches is not padded by its words)
  const fitsContent = (el) => {
    // the style attribute is put back as it was written, so a live page (live.ts) ends exactly as it began
    const back = scrollBack(el), h0 = el.getBoundingClientRect().height, st = el.style, was = el.getAttribute('style');
    // the box, or a scroller inside, grows and so loses its place: each is put back too
    const inner = [el, ...el.querySelectorAll('*')].filter((e) => e.scrollTop || e.scrollLeft).map((e) => [e, e.scrollLeft, e.scrollTop]);
    st.height = 'max-content'; st.minHeight = '0'; st.alignSelf = 'flex-start'; st.flex = 'none';
    const h1 = el.getBoundingClientRect().height;
    if (was === null) el.removeAttribute('style'); else el.setAttribute('style', was);
    // a page, or a list in it, moves when it is shorter for a moment: put each one back, so every piece is measured at the scroll the picture is taken at
    back();
    for (const [e, l, t] of inner) { e.scrollLeft = l; e.scrollTop = t; }
    return Math.abs(h0 - h1) <= 0.5;
  };
  const capsCanvas = document.createElement('canvas');
  const box = (r) => ({ x: r.left + sx, y: r.top + sy, w: r.width, h: r.height });
  const hasPaint = (cs) => (col(cs.backgroundColor) && col(cs.backgroundColor) !== 'rgba(0, 0, 0, 0)' && col(cs.backgroundColor) !== 'transparent') || ['Top', 'Right', 'Bottom', 'Left'].some((s) => parseFloat(cs['border' + s + 'Width']) > 0 && cs['border' + s + 'Style'] !== 'none') || (cs.boxShadow && cs.boxShadow !== 'none');
  // a component the page's own HTML names: one it marks (data-lint-name, data-lint-top) or a semantic one (dialog, menu, toolbar, group, region, search, form, table, navigation, listbox, tablist) named by its aria-label, its labelling element, its caption or legend, or its first heading; a semantic one with no name is reported, so the lint can ask for an aria-label
  const hasTops = !!document.querySelector('[data-lint-top]');
  const SEMANTIC = /^(dialog|alertdialog|menu|menubar|toolbar|group|region|search|form|table|grid|navigation|listbox|tablist|radiogroup)$/;
  const semantic = (a) => {
    const role = a.getAttribute('role');
    const tag = a.tagName.toLowerCase();
    const named = a.getAttribute('aria-label') || (a.getAttribute('aria-labelledby') ? a.getAttribute('aria-labelledby').split(' ').map((i) => (document.getElementById(i) || {}).textContent || '').join(' ') : '');
    const kind = role ? (SEMANTIC.test(role) ? role : '') : ({ dialog: 'dialog', form: 'form', table: 'table', nav: 'navigation', search: 'search', fieldset: 'group' }[tag] || ((tag === 'section' || tag === 'aside') && named ? 'region' : ''));
    if (!kind) return null;
    const inner = (a.querySelector(':scope > legend, :scope > caption') || (kind === 'dialog' || kind === 'menu' || kind === 'region' ? a.querySelector('h1,h2,h3,h4,h5,h6,[role=heading]') : null));
    const name = (named || (inner ? inner.textContent : '') || '').replace(/\s+/g, ' ').trim();
    return { kind, name };
  };
  const components = (el) => {
    const path = [];
    let unnamed;
    let inTop = false;
    for (let a = el; a && a !== document.body; a = a.parentElement) {
      const sem = semantic(a);
      const n = a.getAttribute('data-lint-name') || a.getAttribute('data-lint-top') || (sem && sem.name);
      if (n) path.unshift(n);
      else if (sem && !unnamed) unnamed = sem.kind + '|' + idOf(a);
      if (a.hasAttribute('data-lint-top')) { inTop = true; break; }
    }
    // when the page marks the components under review, what lies outside them (the hero, a theme switch) is not judged
    return { path: path.length ? path : undefined, inTop, unnamed: hasTops && !inTop ? undefined : unnamed };
  };
  const idOf = (el) => { if (!ids.has(el)) ids.set(el, 'i' + ids.size); return ids.get(el); };
  // colour maths shared by the text, picture and edge contrast: channels, a colour laid over another, relative luminance, and the plain colour an element is drawn on (null over a picture or gradient)
  const rgbaOf = (c) => { const q = /^rgba?\(([^)]+)\)$/.exec(c.trim()); if (!q) return null; const v = q[1].split(/[ ,\/]+/).filter(Boolean).map(Number); return [v[0], v[1], v[2], v.length > 3 ? v[3] : 1]; };
  const over = (f, b) => [0, 1, 2].map((i) => f[i] * f[3] + b[i] * (1 - f[3])).concat([1]);
  const lum = (c) => { const f = c.slice(0, 3).map((x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); }); return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2]; };
  const ratioOf = (a, b) => Math.round(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)) * 100) / 100;
  const hexOf = (c) => '#' + c.slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
  // whether the room between a parent's children is free space rather than a spacing choice: space-between, space-around or space-evenly, or an auto margin that takes what is left ('x' along a row, 'y' down a column)
  const spreadOf = (p) => {
    const pcs = getComputedStyle(p);
    if (!/flex|grid/.test(pcs.display)) return '';
    const column = /^column/.test(pcs.flexDirection) && /flex/.test(pcs.display);
    const axis = column ? 'y' : 'x';
    if (/^(space-between|space-around|space-evenly)$/.test(pcs.justifyContent)) return axis;
    if (pcs.flexWrap !== 'nowrap' || /grid/.test(pcs.display)) return '';
    const kids = [...p.children].filter((c) => { const q = getComputedStyle(c); return q.display !== 'none' && q.position !== 'absolute' && q.position !== 'fixed'; });
    const inner = column ? p.clientHeight - parseFloat(pcs.paddingTop) - parseFloat(pcs.paddingBottom) : p.clientWidth - parseFloat(pcs.paddingLeft) - parseFloat(pcs.paddingRight);
    const size = (c) => (column ? c.getBoundingClientRect().height : c.getBoundingClientRect().width);
    const margin = (c) => { const q = getComputedStyle(c); return column ? parseFloat(q.marginTop) + parseFloat(q.marginBottom) : parseFloat(q.marginLeft) + parseFloat(q.marginRight); };
    const free = inner - kids.reduce((n, c) => n + size(c), 0) - (parseFloat(column ? pcs.rowGap : pcs.columnGap) || 0) * Math.max(0, kids.length - 1);
    return free > 1 && Math.abs(kids.reduce((n, c) => n + margin(c), 0) - free) <= 1 ? axis : '';
  };
  // the pictures and gradients on the page, found once: text laid over one (a caption on a photo's scrim) has no plain colour behind it
  let pictures;
  const picturesOn = () => pictures || (pictures = [...document.querySelectorAll('*')].filter((e) => /^(IMG|VIDEO|CANVAS|PICTURE)$/.test(e.tagName) || getComputedStyle(e).backgroundImage !== 'none').map((e) => ({ e, r: e.getBoundingClientRect() })).filter((x) => x.r.width > 0 && x.r.height > 0));
  const behind = (start) => {
    const layers = [];
    let base = null;
    for (let p = start; p; p = p.parentElement) {
      const ps = getComputedStyle(p);
      if (ps.backgroundImage !== 'none') return null;
      const c = rgbaOf(col(ps.backgroundColor));
      if (c && c[3] > 0) { layers.push(c); if (c[3] >= 1) { base = p; break; } }
    }
    if (!layers.length || layers[layers.length - 1][3] < 1) return null;
    // a picture drawn on that plain colour, under the middle of the element (a sibling, not an ancestor), is what the element is read against
    const sr = start.getBoundingClientRect(), cx = sr.left + sr.width / 2, cy = sr.top + sr.height / 2;
    if (picturesOn().some(({ e, r }) => base.contains(e) && !e.contains(start) && !start.contains(e) && cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom)) return null;
    let bg = layers.pop();
    while (layers.length) bg = over(layers.pop(), bg);
    return bg;
  };
  // a paint's color; null for none, or for a gradient or pattern, which has no one color to read
  const paintOf = (css) => (css === 'none' || css.startsWith('url(') ? null : rgbaOf(col(css)));
  // the colour of a drawing that stands out most from what is behind it, among those spanning half of it or more
  const clearest = (svg, bg) => {
    const size = svg.getBoundingClientRect();
    const shapes = [...svg.querySelectorAll('path,circle,rect,line,polyline,polygon,ellipse')].filter((n) => !n.closest('defs,mask,clipPath,symbol,pattern,marker')).map((n) => ({ n, cs: getComputedStyle(n), r: n.getBoundingClientRect() }));
    // a rectangle drawn later, or a later circle over a circle, hides what lies wholly under it
    const hidden = (a, i) => shapes.slice(i + 1).some((b) => {
      if (b.n.tagName !== 'rect' && !(b.n.tagName === 'circle' && a.n.tagName === 'circle')) return false;
      const f = paintOf(b.cs.fill);
      return !!f && f[3] * Number(b.cs.fillOpacity) * Number(b.cs.opacity) === 1 && b.r.left <= a.r.left && b.r.top <= a.r.top && b.r.right >= a.r.right && b.r.bottom >= a.r.bottom;
    });
    // whether a fill draws anything: crossed lines enclose nothing, though their fill is black by default. The points
    // tried are off the diagonals, as one on a line counts as inside
    const encloses = (n) => {
      const q = n.getBBox(), steps = [...Array(24).keys()];
      return q.width > 0 && q.height > 0 && steps.some((x) => steps.some((y) => n.isPointInFill(new DOMPoint(q.x + (q.width * (x + 0.5)) / 24, q.y + (q.height * (y + 0.37)) / 24))));
    };
    const spans = new Map();
    shapes.forEach((a, i) => {
      // no boxes: it, or a group it's in, isn't displayed
      if (!a.n.getClientRects().length || a.cs.visibility === 'hidden' || hidden(a, i)) return;
      let fade = 1;
      for (let p = a.n; p; p = p.parentElement) fade *= Number(getComputedStyle(p).opacity);
      for (const [css, o] of [[a.cs.fill !== 'none' && encloses(a.n) ? a.cs.fill : 'none', a.cs.fillOpacity], [parseFloat(a.cs.strokeWidth) ? a.cs.stroke : 'none', a.cs.strokeOpacity]]) {
        const c = paintOf(css);
        if (!c) continue;
        c[3] *= fade * Number(o);
        const was = spans.get(c.join()) || { c, plain: rgbaOf(col(css)), l: Infinity, t: Infinity, r: -Infinity, b: -Infinity };
        spans.set(c.join(), { ...was, l: Math.min(was.l, a.r.left), t: Math.min(was.t, a.r.top), r: Math.max(was.r, a.r.right), b: Math.max(was.b, a.r.bottom) });
      }
    });
    const wide = [...spans.values()].filter((s) => s.c[3] > 0 && s.r - s.l >= size.width / 2 && s.b - s.t >= size.height / 2);
    const rated = wide.map((s) => ({ ratio: ratioOf(lum(over(s.c, bg)), lum(bg)), data: { fg: hexOf(s.plain), bg: hexOf(bg), fade: Math.round(s.c[3] * 100) / 100 } }));
    return rated.sort((x, y) => y.ratio - x.ratio)[0];
  };
  const okOf = (el) => {
    // the element's own mark, or its control's (a mark on a button covers its label), never a far ancestor's
    const out = [];
    for (let e = el, i = 0; e && e !== document.documentElement; e = e.parentElement, i++) {
      // up through plain wrappers (button > span > span) to the control; never past it, never into a far ancestor
      if (e !== el && !e.matches(CONTROL) && !(i < 4 && /^(SPAN|I|B|EM|STRONG|SMALL)$/.test(e.tagName))) break;
      const v = e.getAttribute && e.getAttribute('data-lint-ok');
      if (!v) continue;
      for (const part of v.split(';')) {
        const m = /^\s*([\w-]+)\s*:\s*(.+?)\s*$/.exec(part);
        // a reason is words, never a blank or a dash
        if (m && /[A-Za-z]{3}/.test(m[2])) out.push({ rule: m[1], reason: m[2] });
      }
    }
    return out;
  };
  // what a person calls the place an item sits in: a data-lint-name, an aria-label, or the short
  // heading just before a container, nearest first
  const areaOf = (el) => {
    const root = win.__lintScope && document.querySelector(win.__lintScope);
    const out = [];
    for (let a = el.parentElement; a && a !== document.body && out.length < 3; a = a.parentElement) {
      let t = a.getAttribute('data-lint-name') || a.getAttribute('aria-label') || '';
      const p = a.previousElementSibling;
      if (!t && p && !p.matches(CONTROL) && !p.querySelector(CONTROL) && p.children.length <= 2) {
        const w = (p.textContent || '').trim();
        if (w && w.length <= 40) t = w;
      }
      if (t && !out.includes(t)) out.push(t);
      if (a === root) break;
    }
    return out;
  };
  // an element's words as one line, read once: a long page's wrappers hold all its text, and each piece in them asks again
  const textRead = new Map();
  const textOf = (el) => { let t = textRead.get(el); if (t === undefined) textRead.set(el, (t = (el.textContent || '').replace(/\s+/g, ' ').trim())); return t; };
  const labelOf = (el) => {
    const a = el.getAttribute('aria-label') || el.getAttribute('alt') || el.getAttribute('title');
    // a text split in two nodes reads as one text; an element between two is a break
    const own = [...el.childNodes].map((n) => (n.nodeType === 3 ? n.textContent : ' ')).join('').replace(/\s+/g, ' ').trim();
    // a box that holds only a short text (a pill around its words) is named by those words
    const all = textOf(el);
    const s = a || own || (all.length <= 40 ? all : '');
    if (s) return '"' + s + '"';
    const tag = el.tagName.toLowerCase();
    const ctl = el.parentElement && el.parentElement.closest(CONTROL);
    if ((tag === 'svg' || tag === 'img') && ctl) return 'the icon in ' + labelOf(ctl);
    if (tag === 'svg') return 'an icon';
    if (tag === 'img') return 'a picture';
    // a control that holds only a picture (no words, no label) is an icon button, not a plain box
    const iconOnly = el.matches(CONTROL) && !!el.querySelector('svg,img');
    // a plain box has no name of its own (its classes are plumbing): it is named by the nearest words it sits in
    for (let p = el.parentElement, n = 0; p && p !== document.body && n < 4; p = p.parentElement, n++) {
      const a2 = p.getAttribute('aria-label') || p.getAttribute('title');
      const all2 = textOf(p);
      const w = a2 || (all2.length <= 40 ? all2 : '');
      if (w) return (iconOnly ? 'an icon button' : 'a box') + ' in "' + w + '"';
    }
    return iconOnly ? 'an icon button' : 'a box';
  };
  const containerOf = (el) => {
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (p.matches(CONTROL) || hasPaint(cs)) return p;
    }
    return el.parentElement;
  };
  // something drawn over the item (a dimmed backdrop behind a sheet) hides it: it is judged on its own screen, not under this one
  // scrollIntoView also scrolls a sideways carousel or a sheet's list around the item: put each one back
  const scrollBack = (el) => {
    const saved = [];
    for (let p = el.parentElement; p; p = p.parentElement) if (p.scrollLeft || p.scrollTop || p.scrollWidth > p.clientWidth || p.scrollHeight > p.clientHeight) saved.push([p, p.scrollLeft, p.scrollTop]);
    const px = win.scrollX, py = win.scrollY;
    return () => { for (const [p, l, t] of saved) { p.scrollLeft = l; p.scrollTop = t; } win.scrollTo(px, py); };
  };
  // scrollIntoView moves boxes that hide their overflow too, which no reader can scroll
  const fixedScroll = (el) => {
    const held = [];
    const hides = (o) => o === 'hidden' || o === 'clip';
    for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
      const c = getComputedStyle(p), top = p.scrollTop, left = p.scrollLeft;
      if (hides(c.overflowY)) held.push(() => p.scrollTop !== top);
      if (hides(c.overflowX)) held.push(() => p.scrollLeft !== left);
    }
    if ([document.documentElement, document.body].some((e) => hides(getComputedStyle(e).overflowY))) { const y = win.scrollY; held.push(() => win.scrollY !== y); }
    return () => held.some((moved) => moved());
  };
  // a key of a pad (a grid of rows and columns), as big as one of the pad's squares: a wide 0 spans three
  const keyOf = (el, cs, r) => {
    const g = el.parentElement ? getComputedStyle(el.parentElement) : null;
    if (!g || g.display !== 'grid' || g.gridTemplateColumns.split(' ').length < 2 || g.gridTemplateRows.split(' ').length < 2) return null;
    const one = (size, start, end, gap, tracks) => {
      // a line below zero is counted back from the last one: 1 / -1 is the full width
      const at = (line) => (Number(line) < 0 ? tracks.split(' ').length + 2 : 0) + Number(line);
      const n = Number((/span (\d+)/.exec(start + ' ' + end) || [])[1]) || Math.abs(at(end) - at(start)) || 1;
      return (size - (n - 1) * (parseFloat(gap) || 0)) / n;
    };
    return { w: one(r.width, cs.gridColumnStart, cs.gridColumnEnd, g.columnGap, g.gridTemplateColumns), h: one(r.height, cs.gridRowStart, cs.gridRowEnd, g.rowGap, g.gridTemplateRows) };
  };
  // the scrolls a reader can make that might get a piece out from under what covers it. A table that scrolls both ways
  // under its headings also gets it to a quarter, half and three quarters of the way across and down
  const scrollsFor = (el) => {
    const ways = ['center', 'start', 'end'].map((block) => () => el.scrollIntoView({ block, inline: 'nearest' }));
    const can = (o, size, view) => (o === 'auto' || o === 'scroll') && size > view + 1;
    for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
      const c = getComputedStyle(p), box = p;
      if (!can(c.overflowX, p.scrollWidth, p.clientWidth) && !can(c.overflowY, p.scrollHeight, p.clientHeight)) continue;
      const parts = [0.25, 0.5, 0.75];
      for (const x of parts) for (const y of parts) ways.push(() => {
        const r = el.getBoundingClientRect(), b = box.getBoundingClientRect();
        box.scrollTo({ left: box.scrollLeft + r.left + r.width / 2 - b.left - b.width * x, top: box.scrollTop + r.top + r.height / 2 - b.top - b.height * y, behavior: 'instant' });
      });
      break;
    }
    return ways;
  };
  // whether a sticky box sits at the edge it sticks to: the window's, or that of the box it scrolls in, inside its
  // border and with or without its padding
  const stuckIn = (p, ps, pr) => {
    let top = [0], bottom = [win.innerHeight];
    for (let a = p.parentElement; a && a !== document.body && a !== document.documentElement; a = a.parentElement) {
      const c = getComputedStyle(a);
      // clip cuts but scrolls nothing, so sticky looks past it
      if (c.overflowY === 'visible' || c.overflowY === 'clip') continue;
      // in a box with nothing to scroll, sticky does nothing: the piece is only where the page put it
      if (a.scrollHeight <= a.clientHeight + 1) return false;
      const r = a.getBoundingClientRect(), t = r.top + parseFloat(c.borderTopWidth), b = r.bottom - parseFloat(c.borderBottomWidth);
      top = [t, t + parseFloat(c.paddingTop)];
      bottom = [b, b - parseFloat(c.paddingBottom)];
      break;
    }
    return top.some((t) => Math.abs(pr.top - t - parseFloat(ps.top)) < 1) || bottom.some((b) => Math.abs(b - pr.bottom - parseFloat(ps.bottom)) < 1);
  };
  // which side a sticky piece (a table's names column) sits at, of the box it scrolls sideways in
  const sideIn = (p, ps, pr) => {
    for (let a = p.parentElement; a && a !== document.body && a !== document.documentElement; a = a.parentElement) {
      const c = getComputedStyle(a);
      if (c.overflowX === 'visible' || c.overflowX === 'clip') continue;
      if (a.scrollWidth <= a.clientWidth + 1) return null;
      const r = a.getBoundingClientRect();
      if (Math.abs(pr.left - r.left - parseFloat(c.borderLeftWidth) - parseFloat(ps.left)) < 1) return 'left';
      return Math.abs(r.right - parseFloat(c.borderRightWidth) - pr.right - parseFloat(ps.right)) < 1 ? 'right' : null;
    }
    return null;
  };
  const scrolls = (p, e) => { const cp = getComputedStyle(p); return p !== e && (cp.overflowY === 'auto' || cp.overflowY === 'scroll') && p.scrollHeight > p.clientHeight + 1; };
  // whether a scroll the reader can make gets a piece clear: tried, not guessed
  const scrollClears = (el, covers, clear) => {
    const back = scrollBack(el), moved = fixedScroll(el);
    const stickyOf = (e) => { for (let p = e; p && !scrolls(p, e); p = p.parentElement) if (getComputedStyle(p).position === 'sticky') return p; return null; };
    // two sticky bars are judged where both stick: one stuck under the other is hidden there, though scrolling back
    // unsticks one of them. A table's heading stays at its edge while it moves along the other way
    const own = stickyOf(el);
    const bars = own ? [own, ...covers.map(stickyOf).filter(Boolean)] : [];
    const edges = () => bars.flatMap((p) => { const c = getComputedStyle(p), b = p.getBoundingClientRect(); return [stuckIn(p, c, b), sideIn(p, c, b)]; });
    const stuck = edges();
    const stillStuck = () => edges().every((e, i) => !stuck[i] || e === stuck[i]);
    for (const scroll of scrollsFor(el)) {
      scroll();
      const got = !moved() && stillStuck() && clear();
      // each way starts from where the page was, or a frame one of them moved would rule out the rest
      back();
      if (got) return true;
    }
    return false;
  };
  // pieces that stick rather than stay fixed: they move along with the box they scroll in until they reach its edge
  const sticks = new Set();
  // whether a piece is pinned to a screen edge or floats over the page, noted on its item
  const place = (el, it) => {
    // fixed to a screen edge, or stuck to it or to the edge of the box it scrolls in (a pop-up's footer): its place is
    // the edge's, whatever moves above it. A piece in a box that scrolls moves with it, so a fixed pop-up round that box
    // doesn't pin it
    for (let p = el; p; p = p.parentElement) { const ps = getComputedStyle(p); const pr = p.getBoundingClientRect(); const stuck = ps.position === 'sticky' && stuckIn(p, ps, pr); const scrolls = p !== el && (ps.overflowY === 'auto' || ps.overflowY === 'scroll') && p.scrollHeight > p.clientHeight + 1; const side = ps.position === 'sticky' && !stuck && sideIn(p, ps, pr); if (stuck || side || (ps.position === 'fixed' && !scrolls)) { it.pinned = side || (pr.top + pr.height / 2 > win.innerHeight / 2 ? 'bottom' : 'top'); if (ps.position === 'sticky') sticks.add(el); break; } if (scrolls) break; }
    if (floatingLayer(el)) { it.floating = true; const layers = raised(el).map(idOf); if (layers.length) it.layers = layers; }
  };
  // what is drawn over a piece: something that paints (not a transparent click-catcher), that is neither it nor its parts
  // a floating layer (a menu, a popover, a dropdown): positioned out of the flow, with a shadow or a menu-like role; it is drawn over what is below it by design
  const floatingLayer = (e) => e.closest('[role=menu],[role=listbox],[role=radiogroup][aria-expanded],[role=tooltip],[popover]') || (() => { for (let n = e; n && n !== document.body; n = n.parentElement) { const q = getComputedStyle(n); if ((q.position === 'absolute' || q.position === 'fixed') && q.boxShadow !== 'none' && Number(q.zIndex) > 0) return n; } return null; })();
  // the raised layers round a piece, the nearest first: a list opened in a menu has its own and the menu's
  const raised = (e) => { const out = []; for (let n = e; n && n !== document.body; n = n.parentElement) { const q = getComputedStyle(n); if ((q.position === 'absolute' || q.position === 'fixed') && q.boxShadow !== 'none' && Number(q.zIndex) > 0) out.push(n); } return out; };
  const openedOver = (top, under) => { const a = raised(top), b = raised(under)[0]; return !!b && a[0] !== b && a.includes(b); };
  let lastCover = null;
  // how many probe points a floating layer (an open menu) is over: what it hides is judged on the screen without it
  let floatHits = 0;
  const paints = (e, x, y, el) => {
    // what is invisible (opacity 0, or inside something that is) draws nothing, whatever it catches taps for
    for (let n = e; n && n !== document.documentElement; n = n.parentElement) { const q = getComputedStyle(n); if (Number(q.opacity) === 0 || q.visibility === 'hidden') return false; }
    const c = getComputedStyle(e), a = /^rgba\(.*,\s*0\)$/.test(col(c.backgroundColor)) || col(c.backgroundColor) === 'transparent';
    const edge = parseFloat(c.borderTopWidth) > 0 && c.borderTopStyle !== 'none' && !/^rgba\(.*,\s*0\)$/.test(col(c.borderTopColor));
    // a field with no fill, over a copy of its own words that draws them, shows only its border there
    if (a && c.backgroundImage === 'none' && /^(INPUT|TEXTAREA)$/.test(e.tagName) && /^rgba\(.*,\s*0\)$/.test(col(c.webkitTextFillColor))) {
      const r = e.getBoundingClientRect(), w = (s) => parseFloat(c['border' + s + 'Width']) || 0;
      const inside = x > r.left + w('Left') && x < r.right - w('Right') && y > r.top + w('Top') && y < r.bottom - w('Bottom');
      const words = el.textContent.trim();
      if (inside && words && !el.matches(CONTROL) && e.value.includes(words)) return false;
    }
    // a transparent button or input with no edge (a tap area laid over a picture) draws nothing of its own, whatever small badge it holds in a corner: the badge is hit, and judged, as itself
    return !a || c.backgroundImage !== 'none' || edge || /^(IMG|SVG|CANVAS|VIDEO)$/i.test(e.tagName) || [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
  };
  // something paints over it when anything from the hit element up to (not including) a parent of the piece paints:
  // a painted sheet whose words sit in transparent layout boxes still covers
  // a hit outside the hit element's own box comes from a pseudo-element reaching past it: an invisible tap area (after:-inset-3) draws nothing there
  const blankReach = (e, x, y) => {
    if (x === undefined) return false;
    const r = e.getBoundingClientRect();
    if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return false;
    return ['::before', '::after'].every((ps) => {
      const c = getComputedStyle(e, ps);
      if (c.content === 'none' || c.content === 'normal') return true;
      const clear = (v) => /^rgba\(.*,\s*0\)$/.test(col(v)) || col(v) === 'transparent';
      const edge = parseFloat(c.borderTopWidth) > 0 && c.borderTopStyle !== 'none' && !clear(c.borderTopColor);
      return clear(c.backgroundColor) && c.backgroundImage === 'none' && !edge && c.boxShadow === 'none' && /^(""|'')$/.test(c.content);
    });
  };
  const over1 = (el, e, x, y) => {
    if (!e || el.contains(e)) return false;
    if (blankReach(e, x, y)) return false;
    // a button laid on a row that is a button itself (a Regenerate pill on a section's row: one may not hold the other) is a part of the row, inside its box
    const ec = e.closest(CONTROL);
    if (ec && el.matches(CONTROL) && !ec.contains(el)) {
      const a = ec.getBoundingClientRect(), b = el.getBoundingClientRect();
      if (a.left >= b.left - 0.5 && a.right <= b.right + 0.5 && a.top >= b.top - 0.5 && a.bottom <= b.bottom + 0.5) return false;
    }
    // an open menu, list or tooltip is drawn over what is below it by design
    // (and over the menu it opened from: a list in an open menu hides what that menu holds)
    if (floatingLayer(e)) { if (!floatingLayer(el) || openedOver(e, el)) floatHits++; return false; }
    for (let n = e; n && !n.contains(el); n = n.parentElement) if (paints(n, x, y, el)) return true;
    return false;
  };
  // where a piece is drawn: a control or picture by its box, a line of words by the words (its box may reach under its neighbours)
  const drawnRect = (el) => {
    if (el.matches(CONTROL) || /^(IMG|SVG)$/i.test(el.tagName)) return el.getBoundingClientRect();
    const rg = document.createRange();
    let box = null;
    for (const n of el.childNodes) {
      if (n.nodeType !== 3 || !n.textContent.trim()) continue;
      rg.selectNodeContents(n);
      const r = rg.getBoundingClientRect();
      if (!r.width) continue;
      box = box ? { left: Math.min(box.left, r.left), top: Math.min(box.top, r.top), right: Math.max(box.right, r.right), bottom: Math.max(box.bottom, r.bottom) } : { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    }
    return box ? { left: box.left, top: box.top, right: box.right, bottom: box.bottom, width: box.right - box.left, height: box.bottom - box.top } : el.getBoundingClientRect();
  };
  // the rectangle each line of a piece's own words takes, when they wrap: the one box that spans them also holds the
  // words beside them, so a point in it may be on another piece that is not drawn over this one
  const lineRects = (el) => {
    if (el.matches(CONTROL) || /^(IMG|SVG)$/i.test(el.tagName)) return [];
    const rg = document.createRange();
    const out = [];
    for (const n of el.childNodes) {
      if (n.nodeType !== 3 || !n.textContent.trim()) continue;
      rg.selectNodeContents(n);
      for (const q of rg.getClientRects()) if (q.width > 0 && q.height > 0) out.push(q);
    }
    return out.some((q) => Math.abs(q.top - out[0].top) > 2) ? out : [];
  };
  // an element with pointer-events: none is never the answer of a hit test, so it is made one while it is looked at
  const covered = (el) => {
    const none = getComputedStyle(el).pointerEvents === 'none';
    // the style attribute is put back as it was written, so a live page (live.ts) ends exactly as it began
    const was = el.getAttribute('style');
    if (none) el.style.setProperty('pointer-events', 'auto', 'important');
    try { return coveredAt(el); } finally { if (none) { if (was === null) el.removeAttribute('style'); else el.setAttribute('style', was); } }
  };
  // a point a box that clips its overflow (a sheet cut to its height, a list that scrolls) leaves out of its own bounds is not drawn there at all: nothing covers it
  const clippedAt = (el, x, y) => { for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) { const c = getComputedStyle(p); if (c.overflowX === 'visible' && c.overflowY === 'visible') continue; const b = p.getBoundingClientRect(); if (x < b.left || x > b.right || y < b.top || y > b.bottom) return true; } return false; };
  // a badge tucked onto a corner (a count on a pin's shoulder): no wider or taller than the box, holding one of its corners, its middle outside the box's middle half, and either small beside it or hanging off its edge (its middle outside the box)
  const badgeAt = (at, e) => {
    const b = e.getBoundingClientRect(), mx = b.left + b.width / 2, my = b.top + b.height / 2;
    const corner = [[at.left, at.top], [at.right, at.top], [at.left, at.bottom], [at.right, at.bottom]].some(([x, y]) => x >= b.left && x <= b.right && y >= b.top && y <= b.bottom);
    const middle = mx > at.left + at.width / 4 && mx < at.right - at.width / 4 && my > at.top + at.height / 4 && my < at.bottom - at.height / 4;
    const outside = mx <= at.left || mx >= at.right || my <= at.top || my >= at.bottom;
    return corner && !middle && b.width <= at.width && b.height <= at.height && (outside || b.width * b.height <= 0.4 * at.width * at.height);
  };
  const coveredAt = (el) => {
    // on screen already: judge what covers it where it is, at five points (a sticky bar over the foot of a list hides what is under it)
    const at = drawnRect(el);
    lastCover = null;
    floatHits = 0;
    if (at.width > 0 && at.height > 0 && at.top >= 0 && at.left >= 0 && at.bottom <= win.innerHeight && at.right <= win.innerWidth) {
      let over = 0;
      const lines = lineRects(el);
      for (const [n, [fx, fy]] of [[0.5, 0.5], [0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]].entries()) {
        const l = lines.length ? lines[n % lines.length] : at;
        const x = l.left + l.width * fx, y = l.top + l.height * fy;
        if (clippedAt(el, x, y)) continue;
        const e = document.elementFromPoint(x, y);
        if (over1(el, e, x, y) && !badgeAt(at, e)) { over++; lastCover = e; }
      }
      return over;
    }
    const back = scrollBack(el);
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const clipped = clippedAt(el, cx, cy);
    const e = document.elementFromPoint(cx, cy);
    back();
    if (!clipped && over1(el, e, cx, cy)) { lastCover = e; return 5; }
    return 0;
  };
  const TAP_ROOM = 44;
  const tapOf = (el) => {
    // where the control sits before it is scrolled into view: the answer is its reach around this box, whatever an inner scroller moves while probing
    const at = el.getBoundingClientRect(), atX = at.left + win.scrollX, atY = at.top + win.scrollY;
    const back = scrollBack(el);
    // a tap on a label's words ticks its checkbox or radio, unless it lands on a control of its own inside the label
    const byLabel = (e) => el.matches('input[type=checkbox],input[type=radio]') && Array.from(el.labels).some((l) => l.contains(e) && e.closest(CONTROL) === l);
    const hit = (x, y) => { const e = document.elementFromPoint(x, y); return !!e && (e === el || el.contains(e) || (e.contains(el) && e.matches('label,a,button')) || byLabel(e)); };
    // the reach where the page now has the control
    const probe = () => {
      const r = el.getBoundingClientRect();
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      // probes sit half a pixel inside each next pixel, so an edge at an exact pixel counts whole
      const reach = (dx, dy) => { let n = 0; while (n < 40 && hit(cx + dx * (r.width / 2 + n + 0.5), cy + dy * (r.height / 2 + n + 0.5))) n++; return n; };
      const l = reach(-1, 0), rt = reach(1, 0), u = reach(0, -1), d = reach(0, 1);
      return { x: atX - l, y: atY - u, w: r.width + l + rt, h: r.height + u + d };
    };
    // elementFromPoint answers only on screen, so bring the control into view, and put it back
    el.scrollIntoView({ block: 'center', inline: 'center' });
    // an open popover or menu is there only until it closes (a scroll closes most), so a tap is judged without it
    const open = [...document.querySelectorAll('[aria-expanded=true][aria-controls]')]
      .map((b) => document.getElementById(b.getAttribute('aria-controls')))
      .filter((p) => p && !p.contains(el) && !p.matches('[aria-modal=true]') && floatingLayer(p))
      .flatMap((p) => [p, ...p.querySelectorAll('*')])
      .map((e) => [e, e.getAttribute('style')]);
    for (const [e] of open) e.style.setProperty('pointer-events', 'none', 'important');
    let out = probe();
    // A bar can lie over the middle of the screen (a dock at the bottom), with no room to scroll the control past it.
    // A reader scrolls it elsewhere, so it is asked again a quarter and three quarters of the way down.
    for (const part of [0.25, 0.75]) {
      if (out.w >= TAP_ROOM && out.h >= TAP_ROOM) break;
      const r = el.getBoundingClientRect();
      win.scrollBy({ top: r.top + r.height / 2 - win.innerHeight * part, behavior: 'instant' });
      const next = probe();
      if (Math.min(next.w, TAP_ROOM) * Math.min(next.h, TAP_ROOM) > Math.min(out.w, TAP_ROOM) * Math.min(out.h, TAP_ROOM)) out = next;
    }
    back();
    for (const [e, was] of open) if (was === null) e.removeAttribute('style'); else e.setAttribute('style', was);
    return out;
  };
  // a pill is as wide as its words; a button given a width of its own (a 80px chip) is not, so its width is held to its neighbours'
  const asWideAsWords = (el, cs, r) => {
    const rg = document.createRange();
    rg.selectNodeContents(el);
    const room = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth);
    return Math.abs(r.width - (rg.getBoundingClientRect().width + room)) <= 1.5;
  };
  const framed = (el) => {
    const r = el.getBoundingClientRect(), p = el.parentElement;
    if (!p || getComputedStyle(p).overflowX === 'visible') return r;
    // overflow is clipped at the frame's padding edge, inside its border
    const b = p.getBoundingClientRect(), pcs = getComputedStyle(p);
    const left = Math.max(r.left, b.left + (parseFloat(pcs.borderLeftWidth) || 0)), right = Math.min(r.right, b.right - (parseFloat(pcs.borderRightWidth) || 0));
    return right > left && (left > r.left || right < r.right) ? new DOMRect(left, r.top, right - left, r.height) : r;
  };
  // turned about a flat axis (the third row of its 3D matrix leans), by more than rounding
  const tipped = (t) => t.startsWith('matrix3d(') && t.slice(9, -1).split(',').some((n, i) => (i === 2 || i === 6) && Math.abs(Number(n)) > 0.01);
  const seen = new Map();
  const buriedEls = new Set();
`;

/**
 * It reads every visible item: box, container, same-kind group and stack, text style. Also tap
 * reach (elementFromPoint) and `data-lint-ok` marks, its own or ancestors'.
 */
export const MEASURE = SETUP + MEASURE_WALK + MEASURE_SCREEN;
