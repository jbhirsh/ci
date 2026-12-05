// The script the lint runs inside the page (ci#250), as text: Stryker runs the tests over
// instrumented code, which can't be sent into a browser (CLAUDE.md), so the page gets an
// expression, not a function. It reads every visible item: its box, its whole container (the
// nearest ancestor that is a control or paints a background, border or shadow), the same-kind
// group and stack it belongs to, its text style, how far a control answers a tap (probed with
// elementFromPoint), and `data-lint-ok="rule: reason; rule: reason"` marks on it or its ancestors.
// Ink is not read here: it is found on the screenshot (capture.ts).

export const MEASURE = String.raw`(() => {
  const SKIP = new Set(['SCRIPT', 'STYLE', 'HEAD', 'META', 'LINK', 'NOSCRIPT', 'TITLE', 'BR', 'PATH', 'CIRCLE', 'RECT', 'G', 'LINE', 'POLYLINE', 'POLYGON', 'USE', 'DEFS']);
  const CONTROL = 'button,a[href],input,select,textarea,summary,label,[role=button],[role=switch],[role=tab],[role=checkbox],[role=link],[role=menuitem]';
  const win = window;
  const sx = win.scrollX, sy = win.scrollY;
  const items = [];
  const ids = new Map();
  const visible = (el, cs, r) => cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0 && r.width > 0 && r.height > 0;
  const box = (r) => ({ x: r.left + sx, y: r.top + sy, w: r.width, h: r.height });
  const hasPaint = (cs) => (cs.backgroundColor && cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'transparent') || ['Top', 'Right', 'Bottom', 'Left'].some((s) => parseFloat(cs['border' + s + 'Width']) > 0 && cs['border' + s + 'Style'] !== 'none') || (cs.boxShadow && cs.boxShadow !== 'none');
  const idOf = (el) => { if (!ids.has(el)) ids.set(el, 'i' + ids.size); return ids.get(el); };
  const okOf = (el) => {
    // the element's own mark, or its control's (a mark on a button covers its label), never a far ancestor's
    const out = [];
    for (let e = el; e && e !== document.documentElement; e = e.parentElement) {
      if (e !== el && !e.matches(CONTROL)) break;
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
  const labelOf = (el) => {
    const a = el.getAttribute('aria-label') || el.getAttribute('alt') || el.getAttribute('title');
    const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' ').replace(/\s+/g, ' ').trim();
    // a box that holds only a short text (a pill around its words) is named by those words
    const all = (el.textContent || '').replace(/\s+/g, ' ').trim();
    const s = a || own || (all.length <= 40 ? all : '');
    if (s) return '"' + (s.length > 28 ? s.slice(0, 27) + '…' : s) + '"';
    const tag = el.tagName.toLowerCase();
    const ctl = el.parentElement && el.parentElement.closest(CONTROL);
    if ((tag === 'svg' || tag === 'img') && ctl) return 'the icon in ' + labelOf(ctl);
    return 'the ' + (tag === 'svg' ? 'icon' : el.classList[0] || tag);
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
  const covered = (el) => {
    const back = scrollBack(el);
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const r = el.getBoundingClientRect();
    const e = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    back();
    return !!e && e !== el && !el.contains(e) && !e.contains(el);
  };
  const tapOf = (el) => {
    const back = scrollBack(el);
    // elementFromPoint answers only on screen, so bring the control into view, and put it back
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const hit = (x, y) => { const e = document.elementFromPoint(x, y); return !!e && (e === el || el.contains(e) || (e.contains(el) && e.matches('label,a,button'))); };
    // probes sit half a pixel inside each next pixel, so an edge at an exact pixel counts whole
    const reach = (dx, dy) => { let n = 0; while (n < 40 && hit(cx + dx * (r.width / 2 + n + 0.5), cy + dy * (r.height / 2 + n + 0.5))) n++; return n; };
    const l = reach(-1, 0), rt = reach(1, 0), u = reach(0, -1), d = reach(0, 1);
    const out = { x: r.left + win.scrollX - l, y: r.top + win.scrollY - u, w: r.width + l + rt, h: r.height + u + d };
    back();
    return out;
  };
  const seen = new Map();
  const walk = (el) => {
    if (SKIP.has(el.tagName.toUpperCase()) || el.closest('svg') && el.tagName.toLowerCase() !== 'svg') return;
    const cs = getComputedStyle(el), r = el.getBoundingClientRect();
    // display: contents draws no box of its own: its children are measured as if they were its parent's
    if (cs.display === 'contents') { for (const ch of el.children) walk(ch); return; }
    if (!visible(el, cs, r)) return;
    // wholly before the page's origin (a skip link parked at left:-9999px) can't be seen, so nothing is judged of it
    if (r.right <= 0 || r.bottom <= 0) return;
    const tag = el.tagName.toLowerCase();
    const isControl = el.matches(CONTROL) && !(tag === 'label' && !el.querySelector('input,select,textarea'));
    const directText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    let kind = null;
    if (tag === 'img' || (el.getAttribute('role') === 'img' && tag !== 'svg')) kind = 'image';
    else if (tag === 'svg') kind = r.width > 96 || r.height > 96 ? 'image' : 'icon';
    else if (isControl) kind = 'control';
    else if (hasPaint(cs) && parseFloat(cs.borderTopLeftRadius) > 0 && r.height <= 64 && r.width <= 320) kind = 'box';
    else if (directText) kind = 'text';
    if (kind && covered(el)) kind = null;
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
      for (let n = top; chain && n !== el; n = n.firstElementChild) chain = n.childElementCount === 1 && !ownText(n);
      const sole = chain && cc.childElementCount === 1 && !ownText(cc);
      const flex = ccs ? /flex|grid/.test(ccs.display) : false;
      const single = cc ? cc.childElementCount + (ownText(cc) ? 1 : 0) === 1 : false;
      const toControl = cc ? cc.matches(CONTROL) : false;
      const self = chain ? getComputedStyle(top).alignSelf : '';
      // an icon beside a label in a row that centres its items (align-items: center) has to sit on the row's middle too, whatever else is in the row; padding that is not even above and below moves the middle, so those rows are not judged
      const pad = ccs ? Math.abs(parseFloat(ccs.paddingTop) + parseFloat(ccs.borderTopWidth) - parseFloat(ccs.paddingBottom) - parseFloat(ccs.borderBottomWidth)) : 1;
      const rowc = chain && !sole && flex && /^row/.test(ccs.flexDirection) && (self === 'center' || ((self === 'auto' || self === 'normal') && ccs.alignItems === 'center')) && pad < 0.5;
      // a glyph with a descender (g, y, comma) pulls the ink's middle down: only text with a capital, digit or ascender and no descender is judged (x-height letters alone sit low by design)
      const txt = (el.textContent || '').trim();
      const level = !txt || (/[A-Z0-9bdfhklt]/.test(txt) && !/[gjpqyQ,;()\[\]{}|@$]/.test(txt));
      const centres = ccs ? {
        x: (own || sole) && (ccs.textAlign === 'center' || (flex && ccs.justifyContent === 'center') || (toControl && single && ccs.textAlign !== 'left' && ccs.textAlign !== 'start')),
        y: (own || rowc || (sole && ((flex && (self === 'center' || ((self === 'auto' || self === 'normal') && ccs.alignItems === 'center'))) || (toControl && single)))) && level,
      } : { x: false, y: false };
      const it = {
        id: idOf(el), label, kind, box: box(r), container: cc ? idOf(cc) : undefined, centres, group, hugs: /^inline/.test(cs.display) || (!!parent && getComputedStyle(parent).display === 'flex' && cs.flexGrow === '0' && cs.flexBasis === 'auto' && directText),
        stack: parent && (kind === 'control' || kind === 'image') ? idOf(parent) + '|' + kind : undefined,
        key: k + '#' + n, ok: okOf(el),
        scrolls: (() => { for (let p = el.parentElement; p; p = p.parentElement) { const o = getComputedStyle(p).overflowX; if ((o === 'auto' || o === 'scroll') && p.scrollWidth > p.clientWidth) return true; } return false; })(),
      };
      if (kind === 'text' || own) it.font = { size: parseFloat(cs.fontSize), weight: Number(cs.fontWeight) || 400, family: cs.fontFamily.split(',')[0].replace(/["']/g, '').trim() };
      if (kind === 'control') it.tap = tapOf(el);
      if (kind === 'icon' || kind === 'text' || own) it.drawsInk = true;
      if (own) it.inkInset = 3;
      items.push(it);
    }
    if (tag !== 'svg') for (const ch of el.children) walk(ch);
  };
  // an open dialog is measured alone: the page behind it is not part of the screen under review
  walk((win.__lintScope && document.querySelector(win.__lintScope)) || document.body);
  const containers = new Set(items.map((i) => i.container).filter(Boolean));
  for (const [el, id] of ids) {
    if (!containers.has(id) || items.some((i) => i.id === id)) continue;
    const r = el.getBoundingClientRect();
    items.push({ id, label: labelOf(el), kind: 'box', box: box(r), ok: okOf(el) });
  }
  // one screen: what starts below the fold (a sheet's long list) is on another screen, and the picture is only this tall
  const shown = items.filter((i) => i.box.y - sy < win.innerHeight);
  return { width: document.documentElement.clientWidth, height: Math.min(Math.ceil(Math.max(0, ...shown.map((i) => i.box.y + i.box.h)) + 16), win.innerHeight), items: shown };
})()
`;
