// The last part of the page script (measure.ts): what is read of the whole screen.

import { DROP_SPARE } from './numbers.ts';

export const MEASURE_SCREEN = String.raw`  // an open dialog is measured alone: the page behind it is not part of the screen under review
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
    // a panel pinned over the page, such as a dock of tabs, hides what lies under it
    const panels = [...document.querySelectorAll('body *')].filter((e) => {
      const cs = getComputedStyle(e);
      return cs.position === 'fixed' && cs.visibility !== 'hidden' && !clear(cs.backgroundColor) && e.getBoundingClientRect().width >= vw * 0.8;
    });
    const under = (el, r) => panels.some((p) => {
      const b = p.getBoundingClientRect();
      if (p.contains(el) || r.left < b.left - 0.5 || r.right > b.right + 0.5 || r.top < b.top - 0.5 || r.bottom > b.bottom + 0.5) return false;
      return p.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    });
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
      if (under(el, r)) continue;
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
