// A picture, larger, on its own layer: the layout lint's review page and visual review's
// before-and-after page (before-after/html.ts) both open it. `openZoom(node)` copies `node` (as
// wide as its style.width says) onto a layer that pans and pinches, and a tap puts it away; a
// mouse pans it as it moves. Text, not a module: it is written into a page.

/** The layer's styles. */
export const ZOOM_CSS = `.zoomer{position:fixed;inset:0;z-index:100;background:rgba(0,0,0,.55);-webkit-backdrop-filter:blur(10px);backdrop-filter:blur(10px);overflow:auto;display:flex;overscroll-behavior:contain;touch-action:pan-x pan-y pinch-zoom;-webkit-overflow-scrolling:touch;padding:64px 16px}.zin{width:max-content;margin:auto}`;

/** The function, for a page's script. */
export const ZOOM_CLIENT = String.raw`  // a picture, larger, on its own layer that can be panned and pinched
  function openZoom(node) {
    var lay = document.createElement('div'), inner = document.createElement('div'), copy = node.cloneNode(true);
    lay.className = 'zoomer';
    inner.className = 'zin';
    var base = Math.max(1, Math.min(4, (window.innerWidth - 32) / Math.max(1, parseFloat(node.style.width) || window.innerWidth)));
    var z = base, page = document.documentElement, held = page.style.overflow;
    lay.setAttribute('role', 'dialog');
    lay.setAttribute('aria-label', 'Picture, larger');
    inner.appendChild(copy);
    // the page behind stays where it is while this layer scrolls
    page.style.overflow = 'hidden';
    // zoom about the middle of what is on screen, and start on the middle of the picture
    var set = function (v) {
      var fx = (lay.scrollLeft + lay.clientWidth / 2) / Math.max(1, lay.scrollWidth), fy = (lay.scrollTop + lay.clientHeight / 2) / Math.max(1, lay.scrollHeight);
      z = Math.max(1, Math.min(8, v));
      inner.style.zoom = String(z);
      lay.scrollLeft = fx * lay.scrollWidth - lay.clientWidth / 2;
      lay.scrollTop = fy * lay.scrollHeight - lay.clientHeight / 2;
    };
    function shut() { lay.remove(); page.style.overflow = held; document.removeEventListener('keydown', esc); }
    function esc(e) { if (e.key === 'Escape') shut(); }
    // a tap anywhere on the larger picture puts it away (a drag that scrolls it makes no click)
    lay.addEventListener('click', shut);
    // a mouse pans the picture as it moves: the pointer's place on the screen is the place on the picture (a finger drags, as the layer scrolls)
    lay.addEventListener('pointermove', function (e) {
      if (e.pointerType !== 'mouse') return;
      var mx = lay.scrollWidth - lay.clientWidth, my = lay.scrollHeight - lay.clientHeight;
      if (mx > 0) lay.scrollLeft = Math.max(0, Math.min(1, e.clientX / Math.max(1, lay.clientWidth))) * mx;
      if (my > 0) lay.scrollTop = Math.max(0, Math.min(1, e.clientY / Math.max(1, lay.clientHeight))) * my;
    });
    document.addEventListener('keydown', esc);
    lay.appendChild(inner); document.body.appendChild(lay);
    set(z);
    Array.prototype.forEach.call(lay.querySelectorAll('.an'), function (a) { a.classList.add('go'); });
  }`;
