// What record.ts draws over the page so a GIF shows the pointer and keys, as
// headless browsers draw no cursor. An init script in a string
// (overlay.test.ts). Its pointer-events-off layer can't change the page, and
// capture listeners can't be blocked. It also cancels a drag of the browser's own.
//
// A modal `<dialog>` or popover sits in the top layer, so the pointer can't be drawn
// over it.

/** The id of the layer the overlay draws on. */
export const LAYER_ID = 'pr-gif-pointer';

// It draws an arrow, a click ring, drag dots, wheel arrows and key labels (timeline.ts's keyLabel). No
// function source goes into the page: under Stryker, helpers would be missing. It notes pointer moves and
// ticks for recordFrames.

/** The page's binding naming a key press: answers timeline.ts's keyLabel. */
export const KEY_LABEL = '__prGifKeyLabel';

/**
 * The overlay, for record.ts's showPointer to install: it calls the KEY_LABEL
 * binding showPointer exposes beside it.
 */
export const OVERLAY_SCRIPT = `
(() => {
const ARROW = 'M4 2 L4 20 L9 15.5 L12.5 22.5 L15.5 21 L12 14 L19 14 Z';
// A mouse drag that starts on a picture or a link starts WebKit's own drag, after which Playwright's next move
// never returns. An element the app marks draggable keeps its drag.
addEventListener('dragstart', (e) => {
  const el = e.target.closest ? e.target : e.target.parentElement;
  if (!el.closest('[draggable="true"]')) e.preventDefault();
}, true);
const start = () => {
  if (document.getElementById('${LAYER_ID}')) return;
  window.__prGifMoves = [];
  const layer = document.createElement('div');
  layer.id = '${LAYER_ID}';
  layer.dataset.prGif = 'layer';
  layer.style.cssText = 'position:fixed;inset:0;z-index:2147483647;pointer-events:none;overflow:hidden';
  const arrow = document.createElement('div');
  arrow.dataset.prGif = 'arrow';
  // Its shadow is a path of the SVG's own, never a CSS filter: WebKit's
  // screencast sends only what a repaint changed, and a filtered element
  // moving leaves its old paint in every frame after (a trail of arrows).
  arrow.innerHTML = '<svg width="26" height="26" viewBox="0 0 24 24" overflow="visible"><path d="' + ARROW + '" transform="translate(0 1)" fill="none" stroke="rgba(0,0,0,.35)" stroke-width="3" stroke-linejoin="round"/><path d="' + ARROW + '" fill="#111" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
  arrow.style.cssText = 'position:absolute;left:-60px;top:-60px;margin:-3px 0 0 -5px';
  const ring = document.createElement('div');
  ring.dataset.prGif = 'ring';
  ring.style.cssText = 'position:absolute;width:34px;height:34px;margin:-17px 0 0 -17px;box-sizing:border-box;border-radius:50%;border:3px solid #e11d48;background:rgba(225,29,72,.18);opacity:0;transform:scale(.4)';
  const wheel = document.createElement('div');
  wheel.dataset.prGif = 'wheel';
  wheel.style.cssText = 'position:absolute;width:30px;height:30px;margin:-15px 0 0 22px;border-radius:50%;background:rgba(225,29,72,.9);color:#fff;font:bold 18px/30px system-ui,sans-serif;text-align:center;opacity:0;transition:opacity .25s';
  const key = document.createElement('div');
  key.dataset.prGif = 'key';
  key.style.cssText = 'position:absolute;left:0;top:0;padding:4px 10px;border-radius:8px;background:rgba(17,17,17,.88);color:#fff;font:600 15px/20px system-ui,sans-serif;white-space:pre;box-shadow:0 2px 8px rgba(0,0,0,.3);opacity:0;transition:opacity .2s';
  layer.append(ring, wheel, key, arrow);
  document.documentElement.appendChild(layer);
  const place = (x, y) => {
    arrow.style.left = ring.style.left = wheel.style.left = x + 'px';
    arrow.style.top = ring.style.top = wheel.style.top = y + 'px';
  };
  // Where the pointer was on the page before, if this load came from a
  // click: kept in the tab's session storage, so a new page doesn't lose it.
  try {
    const was = JSON.parse(sessionStorage.getItem('prGif:pointer'));
    if (was) place(was.x, was.y);
  } catch {}
  // While recording (window.__prGifClip is set), each animation frame notes
  // whether anything in the recorded area moved since the one before: an
  // animation or transition running there (paused ones, and ones off the
  // area, don't count), or the pointer, a key or the wheel. recordFrames
  // reads them to tell a stall in the browser's painting, cut from the GIF, from
  // a page standing still, held (timeline.ts's timeline).
  let stirred = false;
  window.__prGifTicks = [];
  const inArea = (el, area) => {
    if (!el || !el.getBoundingClientRect) return true;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.right > area.x && r.left < area.x + area.width && r.bottom > area.y && r.top < area.y + area.height;
  };
  const tick = () => {
    const area = window.__prGifClip;
    if (area) {
      const moving = stirred || (document.getAnimations ? document.getAnimations() : [])
        .some((a) => a.playState === 'running' && inArea(a.effect && a.effect.target, area));
      window.__prGifTicks.push({ t: Date.now(), moving });
      stirred = false;
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  let down = false;
  const dot = (x, y) => {
    const d = document.createElement('div');
    d.dataset.prGif = 'trail';
    d.style.cssText = 'position:absolute;left:' + x + 'px;top:' + y + 'px;width:8px;height:8px;margin:-4px 0 0 -4px;border-radius:50%;background:rgba(225,29,72,.45);transition:opacity .6s';
    layer.insertBefore(d, ring);
    requestAnimationFrame(() => requestAnimationFrame(() => { d.style.opacity = '0'; }));
    setTimeout(() => d.remove(), 700);
  };
  const move = (e) => {
    place(e.clientX, e.clientY);
    try { sessionStorage.setItem('prGif:pointer', JSON.stringify({ x: e.clientX, y: e.clientY })); } catch {}
    window.__prGifMoves.push({ x: e.clientX, y: e.clientY, t: Date.now() });
    stirred = true;
  };
  const capture = { capture: true, passive: true };
  addEventListener('pointermove', (e) => {
    move(e);
    if (down) dot(e.clientX, e.clientY);
  }, capture);
  // A wheel arrow shows only once something moves: the page or a box in it
  // scrolls, or the page takes the wheel itself (a map's zoom). A wheel at the
  // end of a page moves nothing and draws nothing.
  let fade;
  let heading = '';
  let wheeled = 0;
  const point = () => {
    wheel.textContent = heading;
    wheel.style.opacity = '1';
    clearTimeout(fade);
    fade = setTimeout(() => { wheel.style.opacity = '0'; }, 400);
  };
  addEventListener('wheel', (e) => {
    const across = Math.abs(e.deltaX) > Math.abs(e.deltaY);
    heading = across ? (e.deltaX < 0 ? '\\u2190' : '\\u2192') : e.deltaY < 0 ? '\\u2191' : '\\u2193';
    wheeled = Date.now();
    stirred = true;
    requestAnimationFrame(() => { if (e.defaultPrevented) point(); });
  }, capture);
  addEventListener('scroll', () => { if (Date.now() - wheeled < 300) point(); }, capture);
  // At once on a press, where it was pressed (even with no move before it),
  // so even a short one shows in a frame; slowly away.
  addEventListener('pointerdown', (e) => {
    move(e);
    down = true; ring.style.transition = 'none'; ring.style.opacity = '1'; ring.style.transform = 'scale(1)';
  }, capture);
  const release = () => {
    down = false; ring.style.transition = 'opacity .35s,transform .35s'; ring.style.opacity = '0'; ring.style.transform = 'scale(1.6)';
  };
  addEventListener('pointerup', release, capture);
  addEventListener('pointercancel', release, capture);
  let keyFade;
  let typed = '';
  // Each label waits for the one before, so typing keeps its order.
  let shown = Promise.resolve();
  addEventListener('keydown', (e) => {
    stirred = true;
    const named = window.${KEY_LABEL}({ key: e.key, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, altKey: e.altKey, metaKey: e.metaKey });
    shown = shown.then(() => named).then((label) => {
      if (!label) return;
      // A character, or a space between characters, adds to what's being typed.
      const char = e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey && (e.key !== ' ' || typed !== '');
      typed = char ? typed + e.key : '';
      const text = char ? typed : label;
      requestAnimationFrame(() => requestAnimationFrame(() => {
        key.textContent = text;
        const area = window.__prGifClip || { x: 0, y: 0, width: innerWidth, height: innerHeight };
        const right = area.x + area.width, bottom = area.y + area.height;
        const focused = document.activeElement;
        // What has focus, if any of it is in shot: one off it (scrolled away,
        // or a stand-in on screen for it) would pin the label to an edge, far
        // from anything the GIF shows.
        const r = focused && focused !== document.body ? focused.getBoundingClientRect() : null;
        const box = r && r.width > 0 && r.right > area.x && r.left < right && r.bottom > area.y && r.top < bottom ? r : null;
        const w = key.offsetWidth, h = key.offsetHeight;
        let x = box ? box.left + box.width / 2 - w / 2 : area.x + area.width / 2 - w / 2;
        let y = box ? box.bottom + 8 : bottom - h - 12;
        if (box && y + h > bottom - 4) y = box.top - h - 8;
        x = Math.max(area.x + 4, Math.min(x, right - w - 4));
        y = Math.max(area.y + 4, Math.min(y, bottom - h - 4));
        key.style.left = x + 'px';
        key.style.top = y + 'px';
        key.style.opacity = '1';
        clearTimeout(keyFade);
        keyFade = setTimeout(() => { key.style.opacity = '0'; typed = ''; }, 600);
      }));
    });
  }, true);
};
if (document.readyState === 'loading') addEventListener('DOMContentLoaded', start, { once: true });
else start();
})();
`;
