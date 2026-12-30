// The second part of the page script (measure.ts): the walk that reads each item.

export const MEASURE_WALK = String.raw`  const walk = (el) => {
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
`;
