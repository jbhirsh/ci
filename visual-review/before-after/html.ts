// The before-and-after page (ci#379), one self-contained HTML file: a page menu (a sidebar on a
// wide screen), that page's screens and pop-ups each as Before beside After, switches for the
// differences (outlines) and light mode, an iOS / Desktop toggle, and tap to enlarge. The layout
// lint review page's colours and zoom. Pure: it returns the HTML. Every name in it comes from a
// PR's own files, so they reach the page only as JSON the script writes as text.

import { ZOOM_CLIENT, ZOOM_CSS } from '../layout-lint/zoom-client.ts';
import type { PageGroup } from './model.ts';

export type PageInput = {
  /** such as `BoardGames#629` */
  title: string;
  pages: PageGroup[];
  /** the day the file is deleted, as a person reads it; none when unknown */
  until?: string;
};

const CSS = `:root{color-scheme:dark;--bg:#000;--bg2:#2c2c2e;--surface:#1c1c1e;--text:#f5f5f7;--text2:#a1a1a6;--blue:#0a6fe0;--on:#3a3a3c;--line:#ff37aa}
*{box-sizing:border-box;margin:0;padding:0}
body{background:var(--bg);color:var(--text);font:16px/24px -apple-system,BlinkMacSystemFont,"SF Pro Text","Helvetica Neue",sans-serif}
h1{font-size:22px;line-height:28px}h2{font-size:16px}
.mut,.lab,.changed{color:var(--text2);font-size:14px;line-height:20px}
button,select{font:inherit;color:var(--text);border:0;cursor:pointer}
#app{padding:max(16px,env(safe-area-inset-top)) 16px 48px;display:flex;flex-direction:column;gap:16px}
.seg{display:grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:4px;background:var(--surface);border-radius:12px;padding:4px}
.seg button{height:44px;border-radius:8px;background:none;color:var(--text2)}
.seg button[aria-pressed=true]{background:var(--on);color:var(--text)}
.sws{display:flex;flex-wrap:wrap;gap:8px 24px}
.sw{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:44px;cursor:pointer;position:relative}
.sw input{position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:pointer}
.sw i{width:48px;height:28px;border-radius:14px;background:#39393d;position:relative;flex:none}
.sw i::after{content:"";position:absolute;width:24px;height:24px;border-radius:12px;top:2px;left:2px;background:#fff;transition:left .2s}
.sw input:checked+i{background:var(--blue)}.sw input:checked+i::after{left:22px}
.sw input:focus-visible+i{outline:2px solid var(--line);outline-offset:2px}
select{width:100%;min-height:44px;border:1px solid #636366;border-radius:12px;background:var(--bg2);padding:0 16px}
.side{display:none}
.cards{display:grid;gap:16px;align-items:start}
.card{background:var(--surface);border-radius:16px;padding:12px;display:flex;flex-direction:column;gap:8px;min-width:0}
.pair,.lab{display:grid;grid-template-columns:1fr 1fr;gap:8px;text-align:center}
.wide .pair{grid-template-columns:1fr}.wide .lab{display:none}
.wide figcaption{display:block}
figcaption{display:none;color:var(--text2);font-size:14px;line-height:20px;text-align:left}
.shot{position:relative;cursor:zoom-in;background:none;padding:0;display:block;width:100%;align-self:start}
.shot img{display:block;width:100%;height:auto}
.shot b{position:absolute;border:2px solid var(--line);border-radius:6px;pointer-events:none;display:none}
.diff .shot b{display:block}
.motion .sws,.motion .seg{display:none}
@media (min-width:900px){
#app{display:grid;grid-template-columns:260px minmax(0,1fr);gap:0;padding:0;height:100dvh}
#top{display:none}select{display:none}
.side{display:flex;flex-direction:column;gap:4px;background:var(--surface);padding:24px 12px;overflow:auto}
.side h1,.side p{padding:0 12px}.side p{margin-bottom:12px}
.side button{display:flex;justify-content:space-between;align-items:center;min-height:44px;flex:none;border-radius:8px;background:none;text-align:left;padding:0 12px;gap:8px}
.side button span+span{color:var(--text2)}.side button[aria-pressed=true]{background:var(--blue);color:#fff}.side button[aria-pressed=true] span+span{color:#fff}
.pane{overflow:auto;padding:24px;display:flex;flex-direction:column;gap:16px;min-width:0}
.bar{display:flex;align-items:center;gap:24px;flex-wrap:wrap}.bar h2{margin-right:auto;font-size:22px}.bar .seg{width:240px}
.cards{grid-template-columns:repeat(2,minmax(0,1fr))}.wide .cards{grid-template-columns:1fr}
.wide .pair{grid-template-columns:1fr 1fr}.wide .lab{display:grid}.wide figcaption{display:none}
}
@media (max-width:899px){.sws{order:1}.side{display:none}.bar h2{display:none}.bar,.pane{display:flex;flex-direction:column;gap:16px}}
.zoomer .shot b{display:none}.zoomer.diff .shot b{display:block}`;

const CLIENT = String.raw`(function () {
  var data = JSON.parse(document.getElementById('data').textContent);
  var $ = function (id) { return document.getElementById(id); };
  var make = function (tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
${ZOOM_CLIENT}
  var all = [];
  // GIFs have one view, whatever the toggles say
  data.pages.forEach(function (p) { p.screens.forEach(function (s) { if (!s.motion) s.views.forEach(function (v) { all.push(v); }); }); });
  var sizes = ['phone', 'desktop', 'other'].filter(function (z) { return all.some(function (v) { return v.size === z; }); });
  var themes = [true, false].filter(function (d) { return all.some(function (v) { return v.dark === d; }); });
  var state = { page: 0, size: sizes[0], dark: themes[0] };
  var NAMES = { phone: 'iOS', desktop: 'Desktop', other: 'Other' };
  function picture(v, side, screen, both) {
    var fig = make('figure'), label = both ? 'Before and after' : side === 'before' ? 'Before' : 'After', shot = v[side];
    if (!both) fig.appendChild(make('figcaption', '', label));
    if (!shot) return fig;
    var b = make('button', 'shot');
    b.type = 'button';
    b.setAttribute('aria-label', 'Enlarge ' + screen + ', ' + label.toLowerCase());
    var img = make('img');
    img.src = shot.src; img.width = shot.w; img.height = shot.h; img.alt = screen + ', ' + label.toLowerCase(); img.loading = 'lazy';
    b.appendChild(img);
    v.boxes.forEach(function (r) {
      var o = make('b');
      o.style.cssText = 'left:' + (100 * r.x / shot.w) + '%;top:' + (100 * r.y / shot.h) + '%;width:' + (100 * r.w / shot.w) + '%;height:' + (100 * r.h / shot.h) + '%';
      b.appendChild(o);
    });
    b.addEventListener('click', function () {
      var copy = b.cloneNode(true);
      copy.style.width = Math.min(shot.w, window.innerWidth - 32) + 'px';
      openZoom(copy);
      if (document.body.classList.contains('diff')) document.body.lastChild.classList.add('diff');
    });
    fig.appendChild(b);
    return fig;
  }
  function draw() {
    var page = data.pages[state.page];
    var cards = $('cards');
    cards.textContent = '';
    page.screens.forEach(function (s) {
      // the chosen view, else the nearest the screen changed in, so none is hidden
      var near = function (x) { return (x.size === state.size ? 2 : 0) + (x.dark === state.dark ? 1 : 0); };
      var v = s.views.slice().sort(function (a, b) { return near(b) - near(a); })[0];
      var card = make('section', 'card'), name = s.name + (s.popup ? ' (' + s.popup + ' popup)' : '');
      card.setAttribute('aria-label', name);
      card.appendChild(make('h2', '', name));
      if (!s.motion && near(v) < 3) card.appendChild(make('p', 'changed', 'No change in this view. Showing ' + NAMES[v.size] + (v.dark ? ', dark.' : ', light.')));
      if (!v.before && !s.both) card.appendChild(make('p', 'changed', 'New'));
      if (!v.after) card.appendChild(make('p', 'changed', 'Removed'));
      if (v.changed.length) card.appendChild(make('p', 'changed', 'Changed: ' + v.changed.join(', ')));
      var pair = make('div', s.both ? 'one' : 'pair');
      if (!s.both) {
        var lab = make('div', 'lab');
        lab.appendChild(make('span', '', 'Before')); lab.appendChild(make('span', '', 'After'));
        card.appendChild(lab);
        pair.appendChild(picture(v, 'before', name));
      }
      pair.appendChild(picture(v, 'after', name, s.both));
      card.appendChild(pair);
      cards.appendChild(card);
    });
    $('title').textContent = page.name;
    $('menu').value = String(state.page);
    Array.prototype.forEach.call($('side').querySelectorAll('button'), function (b, i) { b.setAttribute('aria-pressed', String(i === state.page)); });
    if ($('sizes')) Array.prototype.forEach.call($('sizes').children, function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-size') === state.size)); });
    var motion = Boolean(page.screens[0].motion);
    document.body.classList.toggle('wide', state.size === 'desktop' && !motion);
    // the switches change nothing about a GIF
    document.body.classList.toggle('motion', motion);
  }
  var count = data.pages.reduce(function (n, p) { return n + p.screens.filter(function (s) { return !s.motion; }).length; }, 0);
  var noun = function (p) { return p.screens[0].motion ? 'GIF' : 'screen'; };
  var sub = count + (count === 1 ? ' screen' : ' screens') + (data.until ? ' · until ' + data.until : '');
  ['top', 'side'].forEach(function (id) { $(id).appendChild(make('h1', '', data.title)); $(id).appendChild(make('p', 'mut', sub)); });
  data.pages.forEach(function (p, i) {
    var o = make('option', '', p.name + ' · ' + p.screens.length + ' ' + noun(p) + (p.screens.length === 1 ? '' : 's'));
    o.value = String(i);
    $('menu').appendChild(o);
    var b = make('button');
    b.type = 'button';
    b.appendChild(make('span', '', p.name)); b.appendChild(make('span', '', String(p.screens.length)));
    b.addEventListener('click', function () { state.page = i; draw(); });
    $('side').appendChild(b);
  });
  if (sizes.length > 1) sizes.forEach(function (z) {
    var b = make('button', '', NAMES[z]);
    b.type = 'button'; b.setAttribute('data-size', z);
    b.addEventListener('click', function () { state.size = z; draw(); });
    $('sizes').appendChild(b);
  });
  else $('sizes').remove();
  $('menu').addEventListener('change', function (e) { state.page = Number(e.target.value); draw(); });
  $('diff').addEventListener('change', function (e) { document.body.classList.toggle('diff', e.target.checked); });
  if (themes.length > 1) $('light').addEventListener('change', function (e) { state.dark = !e.target.checked; draw(); });
  else $('light').parentNode.remove();
  if (data.pages.length) draw();
})();`;

const escapeText = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The page's HTML. */
export function pageHtml({ title, pages, until }: PageInput): string {
  const data = JSON.stringify({ title, pages, until }).replace(/</g, '\\u003c');
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>${escapeText(title)}: before and after</title><style>${CSS}
${ZOOM_CSS}</style></head><body>
<main id="app">
<nav class="side" id="side" aria-label="Pages"></nav>
<div class="pane">
<header id="top"></header>
<div class="bar"><h2 id="title"></h2><div class="sws"><label class="sw"><span>Differences</span><input type="checkbox" role="switch" id="diff"><i></i></label><label class="sw"><span>Light mode</span><input type="checkbox" role="switch" id="light"><i></i></label></div><div class="seg" id="sizes" role="group" aria-label="Screen size"></div></div>
<select id="menu" aria-label="Page"></select>
<div class="cards" id="cards"></div>
</div>
</main>
<script type="application/json" id="data">${data}</script>
<script>${CLIENT}</script>
</body></html>
`;
}
