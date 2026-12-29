// The script the lint runs inside the page (ci#250), as text: instrumented code can't be sent into
// a browser (CLAUDE.md). Ink is read from the screenshot instead (capture.ts).

import { DROP_SPARE } from './numbers.ts';
import { UNSEEN } from './unseen.ts';

/**
 * It reads every visible item: box, container, same-kind group and stack, text style. Also tap
 * reach (elementFromPoint) and `data-lint-ok` marks, its own or ancestors'.
 */
export const MEASURE = String.raw`(() => {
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
    st.height = 'max-content'; st.minHeight = '0'; st.alignSelf = 'flex-start'; st.flex = 'none';
    const h1 = el.getBoundingClientRect().height;
    if (was === null) el.removeAttribute('style'); else el.setAttribute('style', was);
    // a page, or a list in it, moves when it is shorter for a moment: put each one back, so every piece is measured at the scroll the picture is taken at
    back();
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
  const tapOf = (el) => {
    // where the control sits before it is scrolled into view: the answer is its reach around this box, whatever an inner scroller moves while probing
    const at = el.getBoundingClientRect(), atX = at.left + win.scrollX, atY = at.top + win.scrollY;
    const back = scrollBack(el);
    // elementFromPoint answers only on screen, so bring the control into view, and put it back
    el.scrollIntoView({ block: 'center', inline: 'center' });
    // an open popover or menu is there only until it closes (a scroll closes most), so a tap is judged without it
    const open = [...document.querySelectorAll('[aria-expanded=true][aria-controls]')]
      .map((b) => document.getElementById(b.getAttribute('aria-controls')))
      .filter((p) => p && !p.contains(el) && !p.matches('[aria-modal=true]') && floatingLayer(p))
      .flatMap((p) => [p, ...p.querySelectorAll('*')])
      .map((e) => [e, e.getAttribute('style')]);
    for (const [e] of open) e.style.setProperty('pointer-events', 'none', 'important');
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    // a tap on a label's words ticks its checkbox or radio, unless it lands on a control of its own inside the label
    const byLabel = (e) => el.matches('input[type=checkbox],input[type=radio]') && Array.from(el.labels).some((l) => l.contains(e) && e.closest(CONTROL) === l);
    const hit = (x, y) => { const e = document.elementFromPoint(x, y); return !!e && (e === el || el.contains(e) || (e.contains(el) && e.matches('label,a,button')) || byLabel(e)); };
    // probes sit half a pixel inside each next pixel, so an edge at an exact pixel counts whole
    const reach = (dx, dy) => { let n = 0; while (n < 40 && hit(cx + dx * (r.width / 2 + n + 0.5), cy + dy * (r.height / 2 + n + 0.5))) n++; return n; };
    const l = reach(-1, 0), rt = reach(1, 0), u = reach(0, -1), d = reach(0, 1);
    const out = { x: atX - l, y: atY - u, w: r.width + l + rt, h: r.height + u + d };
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
  const walk = (el) => {
    if (SKIP.has(el.tagName.toUpperCase()) || el.closest('svg') && el.tagName.toLowerCase() !== 'svg') return;
    // what moves on its own has no place to measure (capture.ts marks it)
    if (el.hasAttribute('data-lint-moving')) return;
    const cs = getComputedStyle(el);
    // a face tipped back in 3D (a drum's rows) is drawn in perspective: its size, gaps and contrast there are not the layout's
    if (tipped(cs.transform)) return;
    // a field that reaches past the box it sits in (an input widened under a clipping frame, so a tap anywhere on the frame lands in it) is the part the frame shows
    const r = /^(INPUT|TEXTAREA)$/.test(el.tagName) ? framed(el) : el.getBoundingClientRect();
    // display: contents draws no box of its own: its children are measured as if they were its parent's
    if (cs.display === 'contents') { for (const ch of el.children) walk(ch); return; }
    if (!visible(el, cs, r)) {
      // a box with no area (a portal's root, an empty wrapper) is not judged, but what it holds can still be drawn outside it
      if (cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) > 0 && cs.overflow === 'visible' && !(r.width > 0 && r.height > 0) && !(r.width <= 1 && r.height <= 1 && r.width > 0)) for (const ch of el.children) walk(ch);
      return;
    }
    // what is inside a piece that is hidden is hidden with it: one finding for the piece, not one for each part
    for (let q = el.parentElement; q; q = q.parentElement) if (buriedEls.has(q)) return;
    // wholly before the page's origin (a skip link parked at left:-9999px) can't be seen, so nothing is judged of it
    if (r.right + sx <= 0 || r.bottom + sy <= 0) return;
    // scrolled past: not on the screen, so not judged, though what it holds may be (a body as tall as the screen
    // ends above it on a page scrolled further than that, with all its content below)
    const scrolledPast = r.right <= 0 || r.bottom <= 0;
    // and a box up there that clips what it holds (a list, a frame) takes all of it along
    // (the page's own overflow is the screen's, so body and html clip nothing)
    if (scrolledPast && cs.overflow !== 'visible' && el !== document.body && el !== document.documentElement) return;
    // a drawer or a toast parked beyond the side edge by a transform (translateX(100%)) is out of the way on purpose
    if ((r.left >= win.innerWidth || r.top >= win.innerHeight) && (() => { for (let p = el; p; p = p.parentElement) if (getComputedStyle(p).transform !== 'none') return true; return false; })()) return;
    const tag = el.tagName.toLowerCase();
    const isControl = el.matches(CONTROL) && !(tag === 'label' && !el.querySelector('input,select,textarea'));
    const directText = !unseen(el) && [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    let kind = null;
    if (tag === 'img' || (el.getAttribute('role') === 'img' && tag !== 'svg')) kind = 'image';
    else if (tag === 'svg') kind = r.width > 96 || r.height > 96 ? 'image' : 'icon';
    else if (isControl) kind = 'control';
    else if (hasPaint(cs) && parseFloat(cs.borderTopLeftRadius) > 0 && r.height <= 64 && r.width <= 320) kind = 'box';
    else if (directText) kind = 'text';
    // what something else is drawn over is not judged where it is drawn, but it is reported: a piece hidden is a slip
    let buriedBy = 0;
    // a piece that starts below the first screen is left out of the answer (the filter at the end), so what is
    // drawn over it is not looked for: that scrolls the page to it and probes it, the largest cost of a long page
    const belowFold = r.top >= win.innerHeight;
    // a decoration (a painted box hidden from assistive tech that lets taps through, like confetti and its ring) is no piece of
    // the layout: it may lie under anything, and is no size the boxes like it must match
    if (kind === 'box' && cs.pointerEvents === 'none' && el.closest('[aria-hidden="true"]')) kind = null;
    if (scrolledPast) kind = null;
    if (kind && !belowFold) { floatHits = 0; buriedBy = covered(el); if (floatHits >= 3) kind = null; }
    // under a bar while content scrolls (a list's foot beneath a sticky footer, a page under its tab bar) is what scrolling is:
    // left out, not reported. A piece that is itself fixed does not scroll, and a cover that scrolls with it is a real overlap.
    // a piece inside a box that scrolls (a sheet's list under a fixed sheet) moves with that box, so the fixed sheet round it does not pin it
    const pinnedEl = (e) => { for (let p = e; p; p = p.parentElement) { const cp = getComputedStyle(p); if (cp.position === 'fixed' || cp.position === 'sticky') return true; if (scrolls(p, e)) return false; } return false; };
    const fixedEl = (e) => { for (let p = e; p && !scrolls(p, e); p = p.parentElement) if (getComputedStyle(p).position === 'fixed') return true; return false; };
    // the nearest box that scrolls this piece (the page itself is the window, not a box)
    const scrollerOf = (e) => { for (let p = e.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) { const c = getComputedStyle(p); if (c.position === 'fixed' || c.position === 'sticky') return null; if ((c.overflowY === 'auto' || c.overflowY === 'scroll') && p.scrollHeight > p.clientHeight) return p; } return null; };
    // scrolling could move the piece out from under its cover: tried, not guessed (a header over the top of a page, or a bar over its foot, stays over it at the end of the scroll)
    const uncoverable = () => {
      const saved = lastCover, clear = scrollClears(el, [lastCover], () => covered(el) === 0);
      lastCover = saved;
      return clear;
    };
    const scrolling = () => {
      // a table's heading that sticks to one edge still moves along the other, so it is tried like the rest
      if (!lastCover || fixedEl(el)) return false;
      // a cover that moves with the piece (in the same scrolling box, or just in the page's flow) is a real overlap;
      // one that stays put while the content scrolls (fixed, sticky, or outside the box) is what scrolling gets out from under
      const sc = scrollerOf(el);
      const stays = pinnedEl(lastCover) || (!!sc && !sc.contains(lastCover));
      return stays && uncoverable();
    };
    if (buriedBy > 0 && scrolling()) { if (buriedBy >= 3) kind = null; buriedBy = 0; }
    else if (kind && buriedBy >= 3) {
      buriedEls.add(el);
      // it takes its place in the count for its key, so the next one like it is not paired with the mock's first
      const bl = labelOf(el), bk = el.getAttribute('data-lint-key') || tag + ':' + bl, bn = (seen.get(bk) || 0) + 1;
      seen.set(bk, bn);
      items.push({ id: idOf(el), label: bl, kind: 'box', box: box(r), buried: buriedBy, ok: okOf(el), key: bk + '#' + bn, explicit: !!el.getAttribute('data-lint-key') || undefined });
      kind = null;
    }
    if (kind) {
      const c = containerOf(el);
      const parent = el.parentElement;
      // same component = same tag and the same look apart from colour and size (a chip, selected or not, is one), never the first class name, which in Tailwind is any utility
      const look = [tag, cs.display, cs.fontSize, cs.fontWeight, cs.borderTopLeftRadius, cs.paddingTop, cs.paddingLeft].join(',');
      const group = parent && kind !== 'text' ? idOf(parent) + '|' + look : undefined;
      const label = labelOf(el);
      const k = el.getAttribute('data-lint-key') || tag + ':' + label;
      const n = (seen.get(k) || 0) + 1; seen.set(k, n);
      const own = (kind === 'control' || kind === 'box') && directText;
      const cc = own ? el : c;
      const ccs = cc ? getComputedStyle(cc) : null;
      const ownText = (n) => [...n.childNodes].some((x) => x.nodeType === 3 && x.textContent.trim());
      // the child of the container that holds this item, when nothing else is in it with the item
      let top = el;
      while (top.parentElement && top.parentElement !== cc) top = top.parentElement;
      // sole: nothing else sits in the container beside it (an icon beside a label is not centred by itself)
      let chain = top.parentElement === cc && !!cc;
      const shown = (n) => [...n.children].filter((x) => { const q = x.getBoundingClientRect(); return !(q.width > 0 && q.width <= 1 && q.height > 0 && q.height <= 1); }).length;
      for (let n = top; chain && n !== el; n = n.firstElementChild) chain = shown(n) === 1 && !ownText(n);
      const sole = chain && shown(cc) === 1 && !ownText(cc);
      const flex = ccs ? /flex|grid/.test(ccs.display) : false;
      // a column flex swaps the axes: align-items centres across, justify-content centres down
      const col2 = flex && /^column/.test(ccs.flexDirection);
      const single = cc ? shown(cc) + (ownText(cc) ? 1 : 0) === 1 : false;
      const toControl = cc ? cc.matches(CONTROL) : false;
      const self = chain ? getComputedStyle(top).alignSelf : '';
      // an icon beside a label in a row that centres its items (align-items: center) has to sit on the row's middle too, whatever else is in the row; padding that is not even above and below moves the middle, so those rows are not judged
      const pad = ccs ? Math.abs(parseFloat(ccs.paddingTop) + parseFloat(ccs.borderTopWidth) - parseFloat(ccs.paddingBottom) - parseFloat(ccs.borderBottomWidth)) : 1;
      const rowc = chain && !sole && flex && /^row/.test(ccs.flexDirection) && (self === 'center' || ((self === 'auto' || self === 'normal') && ccs.alignItems === 'center')) && pad < 0.5;
      // a glyph with a descender (g, y, comma) pulls the ink's middle down: only text with a capital, digit or ascender and no descender is judged (x-height letters alone sit low by design)
      const txt = (el.textContent || '').trim();
      // an underline hangs below the baseline as a descender does
      const underlined = [el, ...el.querySelectorAll('*')].some((e) => getComputedStyle(e).textDecorationLine.includes('underline'));
      const level = !txt || (/[A-Z0-9bdfhklt]/.test(txt) && !/[gjpqyQ,;()\[\]{}|@$]/.test(txt) && !underlined);
      const centres = ccs ? {
        x: (own || sole) && (flex ? (col2 ? ccs.alignItems === 'center' : /^(center|space-around|space-evenly)$/.test(ccs.justifyContent)) || (ccs.justifyContent === 'normal' && ccs.display === 'grid' && ccs.justifyItems === 'center') : ccs.textAlign === 'center' || (toControl && single && !/^(left|start|right|end)$/.test(ccs.textAlign))),
        y: (own || rowc || (sole && ((flex && (col2 ? ccs.justifyContent === 'center' : self === 'center' || ((self === 'auto' || self === 'normal') && ccs.alignItems === 'center'))) || (toControl && single)))) && level,
      } : { x: false, y: false };
      const it = {
        id: idOf(el), label, kind, box: box(r), container: cc ? idOf(cc) : undefined, centres, group,
        // a small painted card is a box the padding rule judges too (the larger ones are added below, with the same paint)
        ...(kind === 'box' ? { fits: belowFold ? undefined : fitsContent(el), paint: { bg: col(cs.backgroundColor), border: parseFloat(cs.borderTopWidth) > 0 && cs.borderTopStyle !== 'none' ? parseFloat(cs.borderTopWidth) + 'px ' + col(cs.borderTopColor) : '', radius: parseFloat(cs.borderTopLeftRadius) || 0 } } : {}), hugs: /^inline/.test(cs.display) || (!!parent && getComputedStyle(parent).display === 'flex' && cs.flexGrow === '0' && cs.flexBasis === 'auto' && directText && asWideAsWords(el, cs, r)),
        stack: parent && (kind === 'control' || kind === 'image') ? idOf(parent) + '|' + kind : undefined,
        area: kind === 'control' || kind === 'text' ? areaOf(el) : undefined,
        // the component the page itself names (data-lint-name), from the nearest data-lint-top down: it beats a guess from the words round it
        component: components(el).path,
        ...(tag === 'svg' ? { svg: true } : {}),
        ...(el.parentElement && el.parentElement.closest('[role=switch],[role=slider]') && el.children.length > 0 ? { travel: true } : {}),
        ...(parent && getComputedStyle(parent).display.includes('flex') && parseFloat(cs.flexGrow) > 0 ? { fills: true } : {}),
        ...(components(el).inTop ? { inTop: true } : {}),
        ...(components(el).unnamed ? { unnamed: components(el).unnamed } : {}),
        key: k + '#' + n, ok: okOf(el), explicit: !!el.getAttribute('data-lint-key') || undefined,
        scrolls: (() => { for (let p = el.parentElement; p; p = p.parentElement) { const o = getComputedStyle(p).overflowX; if ((o === 'auto' || o === 'scroll') && p.scrollWidth > p.clientWidth) return true; } return false; })(),
      };
      // inside a list that scrolls up and down (a sheet's body), which runs under the bars laid at its ends
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) { const o = getComputedStyle(p).overflowY; if ((o === 'auto' || o === 'scroll') && p.scrollHeight > p.clientHeight + 1) { it.scrollsUnder = true; const pr = p.getBoundingClientRect(); if (r.top < pr.top - 0.5 || r.bottom > pr.bottom + 0.5) it.cutByScroll = true; break; } }
      // cut at the side of a box that scrolls sideways (a wide table's last column): only the part in view is drawn
      for (let p = el.parentElement, left = r.left, right = r.right; p && p !== document.body; p = p.parentElement) {
        const o = getComputedStyle(p).overflowX;
        if (o !== 'auto' && o !== 'scroll') continue;
        const pr = p.getBoundingClientRect();
        left = Math.max(left, pr.left);
        right = Math.min(right, pr.right);
        if (left > r.left + 0.5 || right < r.right - 0.5) it.inView = { from: left - r.left, w: Math.max(0, right - left) };
      }
      // crossing the top or bottom of the screen: the picture holds only the part in view
      if (!it.cutByScroll && (r.top < -0.5 || r.bottom > window.innerHeight + 0.5) && cs.position !== 'fixed') it.cutByScroll = true;
      // an icon and the words it belongs to: the nearest wrapper that holds words besides it (a few levels up at most), whose box the spacing rule reads as one label
      if (kind === 'icon') for (let g = el.parentElement, n = 0; g && n < 4 && g !== document.body; g = g.parentElement, n++) if ((g.textContent || '').trim()) { it.labelBox = box(g.getBoundingClientRect()); break; }
      if (kind === 'text' || own) it.font = { size: parseFloat(cs.fontSize), weight: Number(cs.fontWeight) || 400, family: cs.fontFamily.split(',')[0].replace(/["']/g, '').trim(), spacing: parseFloat(cs.letterSpacing) || 0 };
      if (kind === 'text' && el.closest('h1,h2,h3,h4,h5,h6,[role=heading]')) it.heading = true;
      if (el.closest('[role=alert],[role=alertdialog]')) it.alert = true;
      // what a plain button shows: its words in one element, so a row or card with a title and a value is not a label, and a visually hidden word is not shown
      if (kind === 'control' && el.matches('button:not([role]),[role=button]')) {
        const parts = [];
        const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let t = walk.nextNode(); t; t = walk.nextNode()) {
          const text = (t.textContent || '').replace(/\s+/g, ' ').trim();
          const q = t.parentElement ? t.parentElement.getBoundingClientRect() : null;
          if (text && q && q.width > 1 && q.height > 1) parts.push({ p: t.parentElement, text });
        }
        it.shown = new Set(parts.map((x) => x.p)).size === 1 ? parts.map((x) => x.text).join(' ').slice(0, 200) : '';
      }
      if (kind === 'text' && cs.textTransform === 'uppercase') it.upper = true;
      let firstPaint = '';
      { const bw = parseFloat(cs.borderTopWidth) || 0; it.style = { color: col(cs.color), bg: col(cs.backgroundColor), border: bw > 0 && cs.borderTopStyle !== 'none' ? bw + 'px ' + col(cs.borderTopColor) : '', radius: parseFloat(cs.borderTopLeftRadius) || 0 }; }
      // an icon is drawn in its stroke or fill colour, and by its paths: both are compared with the mock's
      if (kind === 'icon' && el.tagName.toLowerCase() === 'svg') {
        const shape1 = [...el.querySelectorAll('path,circle,rect,line,polyline,polygon,ellipse')].map((n) => getComputedStyle(n)).find((c) => (c.stroke && c.stroke !== 'none') || (c.fill && c.fill !== 'none')) || cs;
        const paint = shape1.stroke && shape1.stroke !== 'none' ? shape1.stroke : shape1.fill;
        if (paint && paint !== 'none') it.style.color = col(paint);
        firstPaint = paint;
        it.shape = (el.getAttribute('viewBox') || '') + '|' + [...el.querySelectorAll('path,circle,rect,line,polyline,polygon,ellipse')].map((n) => n.tagName + [...n.attributes].filter((a) => !/^(class|style|id|stroke|fill|opacity)/.test(a.name)).map((a) => a.name + '=' + a.value).sort().join(',')).join(';');
      }
      // an icon beside words in a centred row that is no control's own (a winner's crown after a name): the capitals it sits on
      if (kind === 'icon' && !el.closest('button,a[href],label,summary,[role=button]')) {
        for (let g = el.parentElement, n = 0; g && n < 3 && g !== document.body; g = g.parentElement, n++) {
          const gs = getComputedStyle(g);
          if (!gs.display.endsWith('flex') || gs.flexDirection.startsWith('column') || gs.alignItems !== 'center') continue;
          const walk = document.createTreeWalker(g, NodeFilter.SHOW_TEXT);
          const found = [];
          for (let t = walk.nextNode(); t; t = walk.nextNode()) {
            if (!t.textContent.trim() || el.contains(t)) continue;
            // words nobody sees (a screen reader's label) are not what an icon sits beside
            const ps = getComputedStyle(t.parentElement), pb = t.parentElement.getBoundingClientRect();
            if (ps.visibility === 'hidden' || (ps.position === 'absolute' && (pb.width <= 1 || pb.height <= 1))) continue;
            const range = document.createRange();
            range.selectNodeContents(t);
            const wr = range.getBoundingClientRect();
            if (wr.height > 0 && wr.width > 1 && wr.top < r.bottom && r.top < wr.bottom) found.push({ t, wr, lines: range.getClientRects().length });
          }
          if (!found.length) continue;
          const gap = (w) => Math.max(w.left - r.right, r.left - w.right, 0);
          found.sort((x, y) => gap(x.wr) - gap(y.wr));
          const { t, wr, lines } = found[0];
          const ws = getComputedStyle(t.parentElement);
          const pen = document.createElement('canvas').getContext('2d');
          // one line of words, not far bigger or smaller than the icon: an icon beside a block of lines is centred on the block
          const stacked = found.some((o) => Math.abs(o.wr.top - wr.top) > wr.height / 2);
          if (pen && lines === 1 && !stacked && r.height <= parseFloat(ws.fontSize) * 2) {
            pen.font = [ws.fontStyle, ws.fontWeight, ws.fontSize, ws.fontFamily].join(' ');
            const m = pen.measureText('H');
            const cap = m.actualBoundingBoxAscent;
            it.beside = box({ left: wr.left, top: wr.top + m.fontBoundingBoxAscent - cap, width: wr.width, height: cap });
          }
          break;
        }
      }
      // a control that holds a painted shape beside its own words (a label with a switch in it) is compared by its words, as a mock draws them alone
      if ((kind === 'control' || own) && directText && [...el.children].some((c) => c.tagName.toLowerCase() !== 'svg' && !c.textContent.trim() && hasPaint(getComputedStyle(c)))) {
        const rg = document.createRange(), tb = { x: Infinity, y: Infinity, x1: -Infinity, y1: -Infinity };
        for (const n of el.childNodes) if (n.nodeType === 3 && n.textContent.trim()) { rg.selectNodeContents(n); const q = rg.getBoundingClientRect(); tb.x = Math.min(tb.x, q.left); tb.y = Math.min(tb.y, q.top); tb.x1 = Math.max(tb.x1, q.right); tb.y1 = Math.max(tb.y1, q.bottom); }
        it.textBox = box({ left: tb.x, top: tb.y, width: tb.x1 - tb.x, height: tb.y1 - tb.y });
      }
      // the box its own words take: a painted control's fill hides their ink, so the room round them is read from here
      if ((kind === 'control' || own) && directText) {
        const wr = document.createRange(), wb = { x: Infinity, y: Infinity, x1: -Infinity, y1: -Infinity };
        for (const n of el.childNodes) if (n.nodeType === 3 && n.textContent.trim()) { wr.selectNodeContents(n); const q = wr.getBoundingClientRect(); wb.x = Math.min(wb.x, q.left); wb.y = Math.min(wb.y, q.top); wb.x1 = Math.max(wb.x1, q.right); wb.y1 = Math.max(wb.y1, q.bottom); }
        if (wb.x1 > wb.x) it.wordsBox = box({ left: wb.x, top: wb.y, width: wb.x1 - wb.x, height: wb.y1 - wb.y });
      }
      // where its first line's capital letters start and its last line's baseline is, which is what the eye reads a box's padding to (a descender hangs below it and a bare ink edge would count it)
      if (kind === 'text' && directText) {
        const lines = [];
        const crg = document.createRange();
        for (const n of el.childNodes) if (n.nodeType === 3 && n.textContent.trim()) { crg.selectNodeContents(n); for (const q of crg.getClientRects()) if (q.width > 0) lines.push(q); }
        // the width of its own words, whatever block they sit in (a note is as wide as the label beside it)
        if (lines.length) it.wordsW = Math.max(...lines.map((q) => q.right)) - Math.min(...lines.map((q) => q.left));
        if (lines.length) {
          const c2 = capsCanvas.getContext('2d');
          c2.font = cs.fontStyle + ' ' + cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily;
          const m = c2.measureText('H');
          const asc = m.fontBoundingBoxAscent, cap = m.actualBoundingBoxAscent;
          if (asc > 0 && cap > 0) {
            const first = lines.reduce((a, q) => (q.top < a.top ? q : a)), last = lines.reduce((a, q) => (q.bottom > a.bottom ? q : a));
            it.caps = { top: first.top + sy + (asc - cap), base: last.top + sy + asc };
          }
        }
      }
      // how many lines its words run over (the most in any one piece of them): a control whose words wrap is taller than its one-line neighbours by design
      if (kind === 'text' || kind === 'control') {
        const lrg = document.createRange(), walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let most = 0;
        for (let n = walk.nextNode(); n; n = walk.nextNode()) {
          if (!n.textContent.trim()) continue;
          lrg.selectNodeContents(n);
          const tops = new Set();
          for (const q of lrg.getClientRects()) if (q.width > 0) tops.add(Math.round(q.top));
          most = Math.max(most, tops.size);
        }
        if (most > 1) it.lines = most;
      }
      // how many characters sit on its longest line, for the line length rule: prose only, and only when it could be long
      if (kind === 'text' && directText && !el.closest('h1,h2,h3,h4,h5,h6,[role=heading]') && cs.textTransform !== 'uppercase') {
        const wr2 = document.createRange(), rows = new Map();
        let total = 0;
        for (const n of el.childNodes) if (n.nodeType === 3) for (const m of n.data.matchAll(/\S+/g)) {
          total += m[0].length + 1;
          wr2.setStart(n, m.index); wr2.setEnd(n, m.index + 1);
          const q = wr2.getClientRects()[0];
          if (!q || q.width === 0) continue;
          const y = Math.round(q.top), row = rows.get(y) || { c: 0, w: 0 };
          row.c += m[0].length; row.w += 1; rows.set(y, row);
        }
        const most = total >= 60 ? Math.max(0, ...[...rows.values()].map((q) => q.c + q.w - 1)) : 0;
        if (most >= 60) it.chars = most;
      }
      // words in a row with a small piece to their right (a citation chip): wrapped, the width the two leave unused, between them or after the piece; wrapped or not, the line may run up to a citation
      const phrase = cs.display === 'inline' && [...el.parentElement.childNodes].some((n) => n.nodeType === 3 && n.data.trim());
      if (kind === 'text' && directText) {
        // where the box its words may fill ends, not where its longest line does: a line ends short of the box whenever the next word is long
        const reach = (cs.display === 'inline' ? el.parentElement : el).getBoundingClientRect().right;
        for (let c = el, g = el.parentElement, n = 0; g && n < 3 && g !== document.body; c = g, g = g.parentElement, n++) {
          let gs = getComputedStyle(g);
          if (gs.display === 'contents') { g = g.parentElement; if (!g) break; gs = getComputedStyle(g); }
          if (!(gs.display.endsWith('grid') || (gs.display.endsWith('flex') && !gs.flexDirection.startsWith('column')))) continue;
          const mine = c.getBoundingClientRect();
          const after = [...g.children].map((s) => (s === c ? null : s.getBoundingClientRect())).filter((q) => q && q.width > 1 && q.height > 1 && q.left >= mine.right - 1 && q.top < mine.bottom && mine.top < q.bottom).sort((a, b) => a.left - b.left);
          const next = after[0];
          if (!next) continue;
          // a small piece that goes with the words (a citation, a button), not a column of the page's own
          if (next.width > 160 || next.width > mine.width / 2) break;
          // only a citation's link lets the words run long, so only it is asked to stay at the row's end: a close button or a rail does neither
          const links = [...g.children].some((s) => {
            if (s === c || !(s.matches('a[href]') || s.querySelector('a[href]'))) return false;
            const q = s.getBoundingClientRect();
            return q.left >= mine.right - 1 && q.top < mine.bottom && mine.top < q.bottom;
          });
          if (links) it.upToPiece = true;
          if (!(it.lines > 1) || phrase) break;
          const inner = (e, s) => e.getBoundingClientRect().right - (parseFloat(s.paddingRight) || 0) - (parseFloat(s.borderRightWidth) || 0);
          let edge = inner(g, gs);
          // a cap on the row itself leaves the same room, past the row
          if (gs.maxWidth !== 'none' && g.parentElement) {
            const ps = getComputedStyle(g.parentElement);
            const start = g.parentElement.getBoundingClientRect().left + (parseFloat(ps.paddingLeft) || 0) + (parseFloat(ps.borderLeftWidth) || 0);
            const rr = g.getBoundingClientRect();
            const ml = parseFloat(gs.marginLeft) || 0;
            // a centred row's room is its own margins, not room it could have filled
            const centred = ml > 1 && Math.abs(inner(g.parentElement, ps) - rr.right - ml) < 1;
            if (!centred && Math.abs(rr.left - ml - start) < 1) {
              // what sits beside the capped row keeps its own room
              const beside = [...g.parentElement.children].map((s) => (s === g ? null : s.getBoundingClientRect())).filter((q) => q && q.width > 1 && q.height > 1 && q.left >= rr.right - 1 && q.top < rr.bottom && rr.top < q.bottom);
              edge = Math.max(edge, Math.min(inner(g.parentElement, ps), ...beside.map((q) => q.left - (parseFloat(ps.columnGap) || 0))));
            }
          }
          const past = links ? Math.max(0, edge - Math.max(...after.map((q) => q.right))) : 0;
          const slack = next.left - reach - (parseFloat(gs.columnGap) || 0) + past;
          if (slack > 0) it.slack = Math.round(slack);
          break;
        }
      }
      // words the box cuts off (an ellipsis, a clip): the box is narrower or shorter than its text
      if (directText && (kind === 'text' || own) && cs.overflowX !== 'visible' && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1)) it.clipped = true;
      // part of it outside a parent that hides overflow (not one that scrolls)
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        const o = getComputedStyle(p);
        const q = p.getBoundingClientRect();
        const outside = r.left < q.left - 2 || r.right > q.right + 2 || r.top < q.top - 2 || r.bottom > q.bottom + 2;
        // a list that scrolls holds what is past its edge out of sight first: that part is scrolled to, not hidden (a sheet's cards below its peek)
        if (outside && (/^(auto|scroll)$/.test(o.overflowX) || /^(auto|scroll)$/.test(o.overflowY))) break;
        if (!/^(hidden|clip)$/.test(o.overflowX) && !/^(hidden|clip)$/.test(o.overflowY)) continue;
        if (outside) { it.cut = true; break; }
      }
      // how well its text reads: its colour over the plain colour behind it (nothing is said over a picture or gradient)
      // a switched-off control is exempt from the contrast rule (WCAG 1.4.3), as it is meant to look faded
      // a picture is judged the same way, at 3 to 1 (WCAG 1.4.11), in its stroke or fill colour, unless its control also shows words (the words carry the meaning), or it is hidden from assistive tech and in no control (decorative, like a faint stand-in for a missing photo)
      const drawnIcon = kind === 'icon' && el.tagName.toLowerCase() === 'svg' && !!it.style.color && !(el.closest('[aria-hidden="true"]') && !el.closest('button,a,[role=button],[role=tab],[role=menuitem],[role=switch],[role=checkbox],label,summary')) && !(() => { const h = el.closest('button,a,[role=button],[role=tab],[role=menuitem],label,summary'); return !!h && [h, ...h.querySelectorAll('*')].some((n) => [...n.childNodes].some((c) => c.nodeType === 3 && c.data.trim())); })();
      if (((directText && (kind === 'text' || own)) || drawnIcon) && !el.closest(':disabled, [aria-disabled="true"]')) {
        const bg = behind(el);
        if (bg) {
          const paintCss = !drawnIcon ? cs.color : firstPaint.startsWith('url(') ? firstPaint : it.style.color;
          // a drawing whose first shape is a gradient isn't judged, as its colour can't be read
          const fg = paintOf(paintCss);
          // a faded element reads fainter: its opacity, and its parents', lowers the text's own
          if (fg) for (let p = el; p; p = p.parentElement) fg[3] *= Number(getComputedStyle(p).opacity);
          // the colour as it is without any fade, the plain background, and how faded it is: the page offers colours from these
          if (fg) it.contrastData = { fg: hexOf(rgbaOf(col(paintCss))), bg: hexOf(bg), fade: Math.round(fg[3] * 100) / 100 };
          // wholly see-through (the first frame of a fade-in) it is not read at all, so not judged
          if (fg && fg[3] > 0) it.contrast = ratioOf(lum(over(fg, bg)), lum(bg));
          // a drawing of several colours (a dark tile with a light ring) is seen by whichever stands out most, as long as
          // that colour spans at least half of it: a bright speck doesn't make the rest visible
          if (drawnIcon && fg && fg[3] > 0) {
            const best = clearest(el, bg);
            if (best && best.ratio > it.contrast) { it.contrast = best.ratio; it.contrastData = best.data; }
          }
        }
      }
      if ((kind === 'control' || own) && directText && [...el.children].some((c) => c.tagName.toLowerCase() === 'svg' || c.querySelector('svg'))) {
        it.mixed = true;
        // its own words' capitals, from the baseline up: an icon beside them sits on their middle, whatever the padding round them or a descender below
        const words = [...el.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim());
        const range = document.createRange();
        range.selectNodeContents(words);
        const wr = range.getBoundingClientRect();
        const pen = document.createElement('canvas').getContext('2d');
        if (pen && wr.height > 0) {
          pen.font = [cs.fontStyle, cs.fontWeight, cs.fontSize, cs.fontFamily].join(' ');
          const m = pen.measureText('H');
          const cap = m.actualBoundingBoxAscent;
          it.words = box({ left: wr.left, top: wr.top + m.fontBoundingBoxAscent - cap, width: wr.width, height: cap });
        }
      }
      if (kind === 'control') {
        const key = keyOf(el, cs, r);
        if (key) it.square = key;
        if (!belowFold) it.tap = tapOf(el);
        // switched off and letting taps through to what is behind it, it takes no tap at all
        if (cs.pointerEvents === 'none' && el.closest(':disabled, [aria-disabled="true"]')) it.untappable = true;
        // the chosen one of a set (the page's own tab, a selected option, a pressed toggle) is set apart by its weight on purpose
        if (el.matches('[aria-current]:not([aria-current="false"]),[aria-selected="true"],[aria-pressed="true"]')) it.current = true;
        // an icon button: a small picture and no words anyone can see (a screen-reader label is not seen)
        const pics = [...el.querySelectorAll('svg,img')];
        const seesWords = [el, ...el.querySelectorAll('*')].some((n) => [...n.childNodes].some((c) => c.nodeType === 3 && c.data.trim()) && (n.getBoundingClientRect().width > 1 || n.getBoundingClientRect().height > 1));
        const filled = !/^rgba\(.*,\s*0\)$/.test(col(cs.backgroundColor)) && col(cs.backgroundColor) !== 'transparent', edged = parseFloat(cs.borderTopWidth) > 0 && cs.borderTopStyle !== 'none';
        // words drawn by the control's own ::before or ::after (a count beside its icon, kept out of its name) are words beside the icon all the same
        const pseudoWords = ['::before', '::after'].some((w) => { const c = getComputedStyle(el, w).content; return /^["'].*\S.*["']$/.test(c) || /(attr|counter)\(/.test(c); });
        if (pseudoWords) it.pseudoWords = true;
        if (pics.length && !seesWords && !pseudoWords && (filled || edged || cs.backgroundImage !== 'none') && pics.every((p) => { const b = p.getBoundingClientRect(); return b.width <= 40 && b.height <= 40; })) it.iconOnly = true;
      }
      // a box for several lines is taller than a one-line field by what it is for
      if ((kind === 'control' || kind === 'box') && (tag === 'textarea' || el.querySelector('textarea'))) it.multiline = true;
      if ((kind === 'control' || kind === 'box') && (el.matches('input,select,textarea,[role=textbox],[role=combobox],[role=spinbutton],[role=searchbox]') || el.querySelector('input,select,textarea'))) it.field = true;
      // the text size a person taps into: iOS Safari zooms the page when it is under 16px
      if (el.matches('input:not([type]),input[type=text],input[type=search],input[type=email],input[type=url],input[type=tel],input[type=number],input[type=password],input[type=date],input[type=time],input[type=datetime-local],input[type=month],input[type=week],select,textarea,[contenteditable]:not([contenteditable=false])') && !el.matches(':disabled')) it.typeSize = parseFloat(cs.fontSize);
      // a box drawn as a coloured pill (round ends, a strong fill) reads as a badge, so its words belong in the middle
      if (el.matches('input:not([type]),input[type=text]') && !el.matches(':disabled') && parseFloat(cs.borderTopLeftRadius) >= r.height / 2 - 1 && cs.textAlign !== 'center') {
        const fill = rgbaOf(col(cs.backgroundColor));
        if (fill && fill[3] > 0.5 && Math.max(fill[0], fill[1], fill[2]) - Math.min(fill[0], fill[1], fill[2]) > 40) it.pillAside = true;
      }
      // what sets a field or a switch apart from what is round it (WCAG 1.4.11): its border or its fill, whichever stands out more, against the plain colour behind it
      // a switch, checkbox or radio that shows words or a picture is known by them (a segmented option, an icon button), so only a field or a bare mark needs its edge
      // a card that is one label round a checkbox or radio is known by the mark and its words
      const choiceCard = el.matches('label') && !!el.innerText.trim() && [...el.querySelectorAll('input,select,textarea')].every((i) => i.type === 'checkbox' || i.type === 'radio') && [...el.querySelectorAll('input')].some((i) => i.getBoundingClientRect().width > 1 && getComputedStyle(i).visibility !== 'hidden' && +getComputedStyle(i).opacity > 0);
      if ((it.field || (el.matches('[role=switch],[role=checkbox],[role=radio],[role=slider],input:not([type=hidden])') && !(el.innerText || '').trim() && !el.querySelector('svg,img'))) && !el.closest(':disabled, [aria-disabled="true"]')) {
        const around = behind(el.parentElement);
        if (around) {
          const edge = (cssc, what) => { const c = rgbaOf(col(cssc)); if (!c || c[3] <= 0) return null; const k = over(c, around); return { fg: hexOf(k), bg: hexOf(around), ratio: ratioOf(lum(k), lum(around)), what }; };
          const found = [['Top', 'Right', 'Bottom', 'Left'].every((s) => parseFloat(cs['border' + s + 'Width']) > 0 && cs['border' + s + 'Style'] !== 'none') ? edge(cs.borderTopColor, 'border') : null, edge(cs.backgroundColor, 'fill')].filter(Boolean);
          // a choice card's faint fill only groups its words; a border drawn round it is still an outline
          if (found.length && !(choiceCard && found.every((q) => q.what === 'fill'))) it.edge = found.reduce((a, q) => (q.ratio > a.ratio ? q : a));
        }
      }
      // a part-ticked box shows a centred dash, and a radio a centred dot; appearance none hands the drawing to the app
      if (el.matches('input[type=checkbox]:not([switch])') && el.checked && !el.indeterminate && cs.appearance !== 'none') it.nativeTick = true;
      if (/^inline$/.test(cs.display)) it.inline = true;
      if (kind === 'text' && cs.textAlign === 'center') it.wordsCentred = true;
      if (/^(absolute|fixed)$/.test(cs.position)) it.positioned = true;
      // one laid over the whole of its relative parent (a textarea over a copy of its words) stands where that parent does
      const host = cs.position === 'absolute' && el.offsetParent;
      if (host && getComputedStyle(host).position === 'relative') {
        const a = el.getBoundingClientRect(), b = host.getBoundingClientRect();
        if (['top', 'right', 'bottom', 'left'].every((s) => Math.abs(a[s] - b[s]) <= 1)) it.overlaid = true;
      }
      if (parent) {
        it.parent = idOf(parent);
        const sp = spreadOf(parent);
        if (sp) it.spread = sp;
        const pcs = getComputedStyle(parent);
        // a row that wraps: the width its lines fill, so a control left alone on a line can be held to it
        if (/flex/.test(pcs.display) && pcs.flexWrap !== 'nowrap' && !/^column/.test(pcs.flexDirection)) {
          const pr = parent.getBoundingClientRect();
          const left = pr.left + parseFloat(pcs.borderLeftWidth) + parseFloat(pcs.paddingLeft);
          it.line = { x: left, w: pr.right - parseFloat(pcs.borderRightWidth) - parseFloat(pcs.paddingRight) - left };
        }
      }
      if (kind === 'icon' || kind === 'text' || own) it.drawsInk = true;
      if (own) it.inkInset = 3;
      // a drawing with a faint part (a spinner's track under its arc): the pixels read only the strong part, so its box stands for its ink
      if (kind === 'icon' && [...el.querySelectorAll('[opacity],[stroke-opacity],[fill-opacity]')].some((p) => ['opacity', 'stroke-opacity', 'fill-opacity'].some((a) => p.hasAttribute(a) && parseFloat(p.getAttribute(a)) < 0.5))) it.faint = true;
      if (buriedBy > 0 && buriedBy < 3) it.buried = buriedBy;
      place(el, it);
      items.push(it);
      // an empty field draws its placeholder: not a text node, so it is measured here as the text it looks like (a mock draws the same words in a span)
      if ((tag === 'input' || tag === 'textarea') && el.getAttribute('placeholder') && !el.value) {
        const ph = el.getAttribute('placeholder'), pcs = getComputedStyle(el, '::placeholder');
        const c3 = capsCanvas.getContext('2d');
        c3.font = cs.fontStyle + ' ' + cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily;
        const lh = (parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.2);
        // from the field's own box: r is only the part a clipping frame shows, so its edge plus the padding counts a widened field's padding twice
        const er = el.getBoundingClientRect();
        const left = er.left + (parseFloat(cs.borderLeftWidth) || 0) + (parseFloat(cs.paddingLeft) || 0);
        const wide = er.right - (parseFloat(cs.borderRightWidth) || 0) - (parseFloat(cs.paddingRight) || 0) - left;
        let tw = c3.measureText(ph).width, th = lh, top = er.top + (er.height - th) / 2;
        // a text area wraps its placeholder at its own width, from its top, as it wraps what is typed
        if (tag === 'textarea') {
          const inner = wide;
          const lines = [''];
          for (const word of ph.split(/\s+/)) {
            const next = lines[lines.length - 1] ? lines[lines.length - 1] + ' ' + word : word;
            if (lines[lines.length - 1] && c3.measureText(next).width > inner) lines.push(word);
            else lines[lines.length - 1] = next;
          }
          tw = Math.max(...lines.map((l) => c3.measureText(l).width));
          top = er.top + (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.paddingTop) || 0);
          // the field clips the lines it has no room for, so they reach nothing below it
          th = Math.min(lh * lines.length, er.bottom - (parseFloat(cs.borderBottomWidth) || 0) - top);
        }
        // one line too long for its field is cut at the field's edge
        tw = Math.min(tw, wide);
        // the words sit where the field aligns them, which in a centred one is not its left edge
        const spare = Math.max(0, wide - tw);
        const px = left + (cs.textAlign === 'center' ? spare / 2 : /^(right|end)$/.test(cs.textAlign) ? spare : 0);
        const pr2 = { left: px, top, width: tw, height: th };
        items.push({
          id: it.id + 'p', label: '"' + ph + '"', kind: 'text', box: box(pr2), container: it.id, centres: { x: false, y: false },
          component: it.component, ...(it.inTop ? { inTop: true } : {}), key: 'placeholder:' + ph + '#' + n, ok: it.ok,
          // it lies where its field lies: in an open menu, on a pinned bar or in a scrolling list, as the field does
          ...(it.floating ? { floating: true, layers: it.layers } : {}), ...(it.pinned ? { pinned: it.pinned } : {}), ...(it.scrollsUnder ? { scrollsUnder: true } : {}), ...(it.cutByScroll ? { cutByScroll: true } : {}),
          font: { size: parseFloat(cs.fontSize), weight: Number(cs.fontWeight) || 400, family: cs.fontFamily.split(',')[0].replace(/["']/g, '').trim(), spacing: parseFloat(cs.letterSpacing) || 0 },
          style: { color: col(pcs.color), bg: col(cs.backgroundColor), border: '', radius: 0 }, drawsInk: true, nested: it.id,
        });
      }
    }
    if (tag !== 'svg') for (const ch of el.children) walk(ch);
  };
  // an open dialog is measured alone: the page behind it is not part of the screen under review
  // an open dialog is the screen under review (the page behind a sheet is judged on its own screen); with none open, the whole page
  const openDialog = [...document.querySelectorAll('[role=dialog],[role=alertdialog],[aria-modal=true],dialog[open]')].filter((d) => { const c = getComputedStyle(d); return c.display !== 'none' && c.visibility !== 'hidden' && d.getBoundingClientRect().width > 0; }).pop();
  walk((win.__lintScope && document.querySelector(win.__lintScope)) || openDialog || document.body);
  // an item inside another (an emphasised word in a heading) is a part of it, not something drawn over it
  const byId = new Map(items.map((i) => [i.id, i]));
  for (const [el, id] of ids) {
    const it = byId.get(id);
    if (!it) continue;
    for (let p = el.parentElement; p; p = p.parentElement) if (ids.has(p) && byId.has(ids.get(p))) { it.nested = ids.get(p); break; }
  }
  // a piece of the page lying under a pinned bar (the tab bar, a header, a pop-up's footer) only because of where the page is
  // scrolled: a scroll the reader can make gets it out, so the bar is not drawn over it. One no scroll gets out is hidden for good
  const pinnedEls = [...ids].filter(([, id]) => byId.get(id)?.pinned).map(([el]) => el);
  const meets = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0;
  const barsOver = (el) => pinnedEls.filter((b) => !b.contains(el) && !el.contains(b) && meets(el.getBoundingClientRect(), b.getBoundingClientRect()));
  for (const [el, id] of ids) {
    const it = byId.get(id);
    if (!it || (it.pinned && !sticks.has(el)) || !barsOver(el).length) continue;
    if (scrollClears(el, barsOver(el), () => !barsOver(el).length)) it.underBar = true;
  }
  // a field's placeholder moves with its field
  for (const it of items) if (it.nested && byId.get(it.nested)?.underBar) it.underBar = true;
  const containers = new Set(items.map((i) => i.container).filter(Boolean));
  for (const [el, id] of ids) {
    if (!containers.has(id) || items.some((i) => i.id === id)) continue;
    const r = el.getBoundingClientRect();
    // a box scrolled past is not on the screen, whatever it holds
    if (r.right <= 0 || r.bottom <= 0) continue;
    const isRoot = !!win.__lintScope && el === document.querySelector(win.__lintScope);
    const cs = getComputedStyle(el), bw = parseFloat(cs.borderTopWidth) || 0;
    // the component itself is compared with the mock's: its fill, border and corners
    const it = { id, label: isRoot ? 'The whole component' : labelOf(el), kind: 'box', box: box(r), ok: okOf(el), fits: r.top >= win.innerHeight ? undefined : fitsContent(el), paint: { bg: col(cs.backgroundColor), border: bw > 0 && cs.borderTopStyle !== 'none' ? bw + 'px ' + col(cs.borderTopColor) : '', radius: parseFloat(cs.borderTopLeftRadius) || 0 }, ...(isRoot ? { key: 'the component#1', style: { color: col(cs.color), bg: col(cs.backgroundColor), border: bw > 0 && cs.borderTopStyle !== 'none' ? bw + 'px ' + col(cs.borderTopColor) : '', radius: parseFloat(cs.borderTopLeftRadius) || 0 } } : {}) };
    // a container is placed as its pieces are: else a fixed bar's words would count as painted over it
    place(el, it);
    items.push(it);
  }
  // how wide a drop-down has to be for what is in it: a box to type in counts only its words (it stretches), and a grid
  // keeps the columns it has. Sizes are tried on the page and put back before anything else is read
  const needOf = (layer) => {
    const saved = [];
    // unwrapped words make the page or a list shorter for a moment, which moves it: each scroll is put back
    const back = scrollBack(layer);
    const inner = [layer, ...layer.querySelectorAll('*')].filter((e) => e.scrollTop || e.scrollLeft).map((e) => [e, e.scrollLeft, e.scrollTop]);
    const set = (el, st) => { saved.push([el, el.getAttribute('style')]); Object.assign(el.style, { transition: 'none', ...st }); };
    const pen = document.createElement('canvas').getContext('2d');
    for (const f of layer.querySelectorAll('input:not([type]),input[type=text],input[type=search],textarea')) {
      const c = getComputedStyle(f);
      pen.font = c.fontStyle + ' ' + c.fontWeight + ' ' + c.fontSize + ' ' + c.fontFamily;
      const around = ['paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth'].reduce((n, k) => n + (parseFloat(c[k]) || 0), 0);
      set(f, { boxSizing: 'border-box', width: Math.ceil(pen.measureText(f.value || f.placeholder || '').width + around) + 'px', minWidth: '0' });
    }
    for (const g of layer.querySelectorAll('*')) {
      const c = getComputedStyle(g);
      if (c.display !== 'grid') continue;
      const drawn = c.gridTemplateColumns;
      const cols = drawn.split(' ');
      // a track that keeps its size in a wider grid is fixed, such as an icon's column
      set(g, { width: g.offsetWidth + 100 + 'px' });
      const wide = getComputedStyle(g).gridTemplateColumns.split(' ');
      g.style.width = '';
      const free = cols.filter((n, i) => wide[i] !== n).map(parseFloat);
      // columns drawn alike stay alike, each as wide as the widest choice; others take what their own needs
      const each = free.every((n) => Math.abs(n - free[0]) < 1) ? 'minmax(max-content, 1fr)' : 'max-content';
      set(g, { gridTemplateColumns: cols.map((n, i) => (wide[i] === n ? n : each)).join(' ') });
    }
    set(layer, { width: 'max-content', minWidth: '0', maxWidth: 'none' });
    const need = layer.offsetWidth;
    for (const [el, st] of saved.reverse()) { st === null ? el.removeAttribute('style') : el.setAttribute('style', st); }
    for (const [e, l, t] of inner) { e.scrollLeft = l; e.scrollTop = t; }
    back();
    return need;
  };
  // a drop-down: a floating layer of choices or boxes, narrower than the screen, that is no pop-up and no tooltip
  const drops = new Set([...ids.keys()].map((el) => floatingLayer(el)).filter(Boolean));
  for (const layer of drops) {
    if (layer.matches('button,a,input,dialog,[role=dialog],[role=alertdialog],[aria-modal=true],[role=tooltip]')) continue;
    if (layer.querySelectorAll('button,a[href],input,[role^=menuitem],[role=option]').length < 2) continue;
    const width = layer.offsetWidth, popup = layer.closest('dialog,[role=dialog],[role=alertdialog],[aria-modal=true]');
    if (!width || width >= win.innerWidth - 1 || (popup && popup.offsetWidth - width < 2)) continue;
    // only a layer a control opened is a drop-down: not a list in the page, a card or a notice. The control may
    // have opened a box round the layer
    let trigger = null;
    for (let p = layer; p && p !== document.body && !trigger; p = p.parentElement) {
      const by = p.id && document.querySelector('[aria-controls="' + CSS.escape(p.id) + '"],[popovertarget="' + CSS.escape(p.id) + '"]');
      trigger = by || (p.parentElement && p.parentElement.querySelector(':scope > [aria-expanded=true]'));
    }
    if (!trigger) continue;
    // as wide as the button that opened it is a choice of its own
    const need = Math.max(needOf(layer), trigger.offsetWidth);
    if (width - need <= ${DROP_SPARE}) continue;
    const id = idOf(layer);
    let it = items.find((i) => i.id === id);
    if (!it) {
      it = { id, label: labelOf(layer), kind: 'box', box: box(layer.getBoundingClientRect()), ok: okOf(layer) };
      place(layer, it);
      items.push(it);
    }
    // it is judged wherever what it holds is: a box of choices names no part of its own
    if (!it.component) {
      const inside = new Set([...ids].filter(([el]) => layer.contains(el)).map(([, id]) => id));
      const held = items.find((i) => i.component && inside.has(i.id));
      const { path, inTop } = components(layer);
      const component = path || (held && held.component);
      if (component) it.component = component;
      if (inTop || (held && held.inTop)) it.inTop = true;
    }
    it.drop = { width, need };
  }
  // the regions the feature under review occupies: each element marked data-lint-feature, and each match of the manifest's selectors
  const featureBoxes = () => {
    const out = [];
    const add = (e, name) => { const r = e.getBoundingClientRect(), cs = getComputedStyle(e); if (r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none') out.push({ name, box: box(r) }); };
    document.querySelectorAll('[data-lint-feature]').forEach((e) => add(e, e.getAttribute('data-lint-feature') || 'feature'));
    for (const sel of win.__lintFeature || []) document.querySelectorAll(sel).forEach((e) => add(e, sel));
    return out;
  };
  // a bar pinned to the bottom edge of a phone screen: it has to reserve the home indicator's space, which WebKit
  // reports as 0, so what is read is whether the bar's own style asks for the safe area (env(safe-area-inset-bottom))
  const reservesInset = (el) => {
    const props = ['padding-bottom', 'padding', 'margin-bottom', 'bottom', 'height', 'min-height'];
    const asks = (st) => props.some((q) => st.getPropertyValue(q).includes('safe-area-inset-bottom'));
    const ruleAsks = (rules) => [...rules].some((r) => (r.cssRules && ruleAsks(r.cssRules)) || (r.selectorText && r.style && asks(r.style) && (() => { try { return el.matches(r.selectorText); } catch { return false; } })()));
    const sheets = [...document.styleSheets].filter((sh) => { try { return !!sh.cssRules; } catch { return false; } });
    return asks(el.style) || sheets.some((sh) => ruleAsks(sh.cssRules));
  };
  const barsOf = () => [...document.querySelectorAll('body *')].flatMap((e) => {
    const cs = getComputedStyle(e);
    if (cs.position !== 'fixed' && cs.position !== 'sticky') return [];
    const r = e.getBoundingClientRect();
    if (r.width < win.innerWidth * 0.8 || r.height <= 0 || r.height > win.innerHeight * 0.25 || cs.visibility === 'hidden' || cs.display === 'none' || Math.abs(win.innerHeight - r.bottom) > 1) return [];
    return [{ box: box(r), clear: reservesInset(e) }];
  });
  // one screen: what starts below the fold (a sheet's long list) is on another screen, and the picture is only this tall
  const shown = items.filter((i) => i.box.y - sy < win.innerHeight && (i.kind === 'box' || i.box.y - sy + i.box.h <= win.innerHeight));
  // a box whose lower contents were left out, such as a long list's last rows, is cut off like a scrolled one
  const left = items.filter((i) => !shown.includes(i));
  const holds = (b, i) => i.box.x >= b.x - 0.5 && i.box.y >= b.y - 0.5 && i.box.x + i.box.w <= b.x + b.w + 0.5 && i.box.y + i.box.h <= b.y + b.h + 0.5;
  for (const b of shown) if (b.kind === 'box' && left.some((i) => holds(b.box, i))) b.cutByScroll = true;
  // a sentence the fold cuts is left out whole: its links still in view say they were in one
  for (const i of shown) if (i.inline && left.some((t) => t.id === i.parent && t.kind === 'text')) i.ofCutText = true;
  const motion = (win.__lintMotion || []).filter((m) => m.el.isConnected).flatMap((m) => {
    const b = m.el.getBoundingClientRect();
    const tag = m.el.tagName.toLowerCase();
    const label = (m.el.getAttribute('aria-label') || m.el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 30);
    return m.list.map((x) => ({ target: tag + (label ? ' "' + label + '"' : ''), what: x.what, ms: Math.round(x.ms), box: { x: b.left + win.scrollX, y: b.top + win.scrollY, w: b.width, h: b.height } }));
  });
  // the whole screen, for the spacing rules: every drawn thing, with no element's kind or size left out (a drawing the items miss is not a gap)
  const viewOf = () => {
    const vh = win.innerHeight, vw = document.documentElement.clientWidth;
    const bars = [...document.querySelectorAll('body *')].filter((e) => {
      const cs = getComputedStyle(e);
      if (cs.position !== 'fixed' && cs.position !== 'sticky' && !e.hasAttribute('data-lint-unstuck')) return false;
      const r = e.getBoundingClientRect();
      return r.width >= vw * 0.8 && r.height > 0 && r.height <= vh * 0.25 && r.bottom >= vh - 40 && r.top > vh / 2 && cs.visibility !== 'hidden';
    });
    const faded = (e) => { for (let p = e; p; p = p.parentElement) if (Number(getComputedStyle(p).opacity) === 0) return true; return false; };
    const clear = (c) => !c || c === 'transparent' || /,\s*0\)$/.test(col(c));
    const content = [];
    const add = (r, draw) => {
      if (r.width <= 1 || r.height <= 0 || r.bottom <= 0 || r.top >= vh || r.right <= 0 || r.left >= vw) return;
      content.push({ x: r.left + sx, y: r.top + sy, w: r.width, h: r.height, ...(draw ? { draw: true } : {}) });
    };
    const root = openDialog || document.body;
    // a table's rows below the part of it in view are not drawn, whatever is drawn where they would be
    const clips = [...root.querySelectorAll('*')].filter((e) => /auto|scroll|hidden/.test(getComputedStyle(e).overflowY));
    // a piece placed on the screen, or on something outside the box, is not cut by it
    const cuts = (b, el) => {
      for (let p = el; p !== b;) {
        const at = getComputedStyle(p).position;
        if (at === 'fixed') return false;
        p = (at === 'absolute' && p.offsetParent) || p.parentElement;
        if (!b.contains(p)) return false;
      }
      return true;
    };
    for (const el of root.querySelectorAll('*')) {
      const tag = el.tagName.toLowerCase();
      if (SKIP.has(el.tagName.toUpperCase()) || (tag !== 'svg' && el.closest('svg'))) continue;
      if (bars.some((b) => b.contains(el))) continue;
      const cs = getComputedStyle(el), r = el.getBoundingClientRect();
      if (!visible(el, cs, r) || faded(el)) continue;
      if (clips.some((b) => b !== el && b.contains(el) && !meets(r, b.getBoundingClientRect()) && cuts(b, el))) continue;
      // confetti and the like: laid over the page, hidden from assistive tech, taking no taps
      if (cs.pointerEvents === 'none' && /^(absolute|fixed)$/.test(cs.position) && el.closest('[aria-hidden="true"]')) continue;
      for (const n of el.childNodes) {
        if (n.nodeType !== 3 || !n.textContent.trim()) continue;
        const rg = document.createRange();
        rg.selectNodeContents(n);
        for (const q of rg.getClientRects()) add(q);
      }
      if (/^(img|video|canvas|svg|input|select|textarea|button|hr|iframe|progress|meter)$/.test(tag) || el.getAttribute('role') === 'img') { add(r, /^(img|video|canvas|iframe)$/.test(tag)); continue; }
      // the page's own background is not a thing on it
      if (r.width >= vw && r.height >= vh * 0.9) continue;
      const sides = ['Top', 'Right', 'Bottom', 'Left'].filter((s) => parseFloat(cs['border' + s + 'Width']) > 0 && cs['border' + s + 'Style'] !== 'none' && !clear(cs['border' + s + 'Color']));
      if (!clear(cs.backgroundColor) || cs.backgroundImage !== 'none' || cs.boxShadow !== 'none' || sides.length === 4) add(r);
      else {
        if (sides.includes('Top')) add(new DOMRect(r.left, r.top, r.width, parseFloat(cs.borderTopWidth)));
        if (sides.includes('Bottom')) add(new DOMRect(r.left, r.bottom - parseFloat(cs.borderBottomWidth), r.width, parseFloat(cs.borderBottomWidth)));
      }
    }
    const scroller = document.scrollingElement || document.documentElement;
    return {
      top: sy,
      height: vh,
      scrolls: scroller.scrollHeight > vh + 1,
      ...(bars.length ? { bar: Math.min(...bars.map((b) => b.getBoundingClientRect().top)) + sy } : {}),
      popup: !!openDialog,
      loading: [...document.querySelectorAll('[aria-busy="true"]')].some((e) => e.getBoundingClientRect().height > 0),
      content,
    };
  };
  return { view: win.__lintScope ? undefined : viewOf(), motion, width: document.documentElement.clientWidth, height: Math.min(Math.ceil(Math.max(0, ...shown.map((i) => i.box.y + i.box.h)) + 16), win.innerHeight), items: shown, features: featureBoxes(), bars: barsOf(), marked: hasTops || undefined, tops: [...document.querySelectorAll('[data-lint-top],[role],dialog,form,table,nav,search,fieldset,section,aside')].filter((e) => e.hasAttribute('data-lint-top') || (semantic(e) && semantic(e).name)).length, names: [...document.querySelectorAll('[data-lint-name],[data-lint-key]')].flatMap((e) => [e.getAttribute('data-lint-name'), e.getAttribute('data-lint-key')]).filter(Boolean) };
})()
`;
