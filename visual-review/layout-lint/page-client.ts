// The review page's script, as text (ci#250), written from the owner's requests. No template literals here: the
// script is a String.raw template.

import { CLIENT_STATE } from './page-client-state.ts';
import { ZOOM_CLIENT } from './zoom-client.ts';

/** What the crop boxes need: the air round a piece, and the smallest crop. */
export const CROP = { PAD: 9, MIN_W: 150, MIN_H: 64 };

/**
 * One piece's crop (`regionOf`), as text: run in-page and by page.ts, so computed once in Node.
 * In-page took 20ms a crop: 10s a load for 12 states, loaded 80 times. Reads only arguments and
 * `CROP`'s names.
 */
export const REGION = String.raw`function regionOf(st, it, only, minHigh) {
  var boxes = ['mock', 'build'].filter(function (s) { return it[s] && (!only || s === only); }).map(function (s) { return it[s]; });
  if (!boxes.length) return { x: 0, y: 0, w: MIN_W, h: 60 };
  var x0 = Math.min.apply(null, boxes.map(function (b) { return b.x; })), y0 = Math.min.apply(null, boxes.map(function (b) { return b.y; }));
  var x1 = Math.max.apply(null, boxes.map(function (b) { return b.x + b.w; })), y1 = Math.max.apply(null, boxes.map(function (b) { return b.y + b.h; }));
  var sizes = ['mock', 'build'].filter(function (s) { return st.size[s] && (!only || s === only); }).map(function (s) { return st.size[s]; });
  var W = Math.max.apply(null, sizes.map(function (z) { return z[0]; })), H = Math.max.apply(null, sizes.map(function (z) { return z[1]; }));
  // the piece itself, before any context above it is added: a crop is trimmed back to it, never into it
  var core = { x0: x0, y0: y0, x1: x1, y1: y1 };
  var dirs = [];
  it.parts.forEach(function (p) { dirs.push(p.dir); });
  var has = function (re) { return dirs.some(function (d) { return re.test(d); }); };
  if (has(/^(higher|lower)$/) && it.above) (only ? [only] : ['mock', 'build']).forEach(function (s) { var a = it.above[s]; if (a) y0 = Math.min(y0, a.y + a.h - 6); });
  // the piece is centred with the context added above it, not on its own
  var ctxY0 = y0;
  // a corner's radius is read at the corner, not over the whole box
  if (dirs.length && dirs.every(function (d) { return d === 'squarer' || d === 'rounder'; })) { x1 = Math.min(x1, x0 + 48); y1 = Math.min(y1, y0 + 48); }
  x0 = Math.max(0, x0 - PAD); y0 = Math.max(0, y0 - PAD);
  x1 = Math.min(W, x1 + PAD); y1 = y1 + PAD + (has(/^(wider|narrower)$/) ? 4 : 0);
  if (x1 - x0 < MIN_W) { var m = (x0 + x1) / 2; x0 = Math.max(0, Math.min(m - MIN_W / 2, W - MIN_W)); x1 = Math.min(W, x0 + MIN_W); }
  var reg = { x: x0, y: y0, w: x1 - x0, h: Math.min(y1, H) - y0 };
  // a crop is never a sliver: at least MIN_H tall (and MIN_W wide above), taken from the picture around the piece
  var tall = Math.max(MIN_H, minHigh || 0);
  if (reg.h < tall) { var ny = Math.max(0, Math.min(reg.y - (tall - reg.h) / 2, H - tall)); reg = { x: reg.x, y: ny, w: reg.w, h: Math.min(tall, H) }; }
  var lim = { w: Math.max(6 * reg.w, 960), h: Math.max(6 * reg.h, 400) };
  // the box's edges are chosen against the pieces round it: a piece a crop would cut is either taken in whole or left out, whichever costs less, and a crop is never cut through a word, control, chip or icon of either picture by more than the air left round a piece
  var pcs = []; (only ? [only] : ['mock', 'build']).forEach(function (s) { pcs = pcs.concat((st.pieces && st.pieces[s]) || []); });
  if (dirs.length && dirs.every(function (d) { return d === 'squarer' || d === 'rounder'; })) return reg;
  pcs = pcs.map(function (b) { return { x: b.x, y: b.y, w: Math.min(b.x + b.w, W) - b.x, h: Math.min(b.y + b.h, H) - b.y }; });
  var near = pcs.filter(function (b) { return b.w <= lim.w && b.h <= lim.h && b.x < reg.x + reg.w + 450 && b.x + b.w > reg.x - 450 && b.y < reg.y + reg.h + 450 && b.y + b.h > reg.y - 450; });
  // the smallest control the piece sits in (a row, a pill): a crop drawn inside it can be centred on the piece only as wide as the control's room on its nearer side
  var hostBox = null;
  near.forEach(function (b) {
    if (b.x <= core.x0 + 1 && b.y <= core.y0 + 1 && b.x + b.w >= core.x1 - 1 && b.y + b.h >= core.y1 - 1 && (b.w > core.x1 - core.x0 + 2 || b.h > core.y1 - core.y0 + 2)) {
      // where the piece sits in several controls (a chip in a row), the room is what they all hold
      hostBox = hostBox ? { x: Math.max(hostBox.x, b.x), y: Math.max(hostBox.y, b.y), w: Math.min(hostBox.x + hostBox.w, b.x + b.w) - Math.max(hostBox.x, b.x), h: Math.min(hostBox.y + hostBox.h, b.y + b.h) - Math.max(hostBox.y, b.y) } : b;
    }
  });
  // a neighbour that overlaps the piece itself (not one that holds it) can't be told apart from it by any crop of the piece: it is not held to the margin
  function meets(b) {
    var ox = Math.min(core.x1, b.x + b.w) - Math.max(core.x0, b.x), oy = Math.min(core.y1, b.y + b.h) - Math.max(core.y0, b.y);
    return ox > 1 && oy > 1 && !(b.x <= core.x0 + 1 && b.y <= core.y0 + 1 && b.x + b.w >= core.x1 - 1 && b.y + b.h >= core.y1 - 1);
  }
  // cost is asked of the same box many times, and of boxes that differ on one axis: each answer is
  // kept, and the pieces a box could cut are first narrowed to those it overlaps up and down (in
  // their own order, so the sum is the same, term for term)
  var meet = near.map(meets), costs = {}, rowsOf = {}, colsOf = {};
  // the pieces a box overlaps on one axis: the search moves one axis at a time, so the other's list is kept
  function overlapping(e) {
    var kx = e.x0 + ',' + e.x1, ky = e.y0 + ',' + e.y1;
    if (rowsOf[ky]) return rowsOf[ky];
    if (colsOf[kx]) return colsOf[kx];
    var rows = [], cols = [];
    for (var i = 0; i < near.length; i++) {
      var b = near[i];
      if (Math.min(e.y1, b.y + b.h) - Math.max(e.y0, b.y) > 1) rows.push(i);
      if (Math.min(e.x1, b.x + b.w) - Math.max(e.x0, b.x) > 1) cols.push(i);
    }
    rowsOf[ky] = rows; colsOf[kx] = cols;
    return rows.length < cols.length ? rows : cols;
  }
  function cost(e) {
    var key = e.x0 + ',' + e.y0 + ',' + e.x1 + ',' + e.y1;
    if (key in costs) return costs[key];
    return (costs[key] = costOf(e));
  }
  function costOf(e) {
    var w = e.x1 - e.x0, ht = e.y1 - e.y0, c = (w + ht) * 0.05;
    var wf = 40, wm = MIN_W, hf = 36, hm = tall;
    if (hostBox && e.x0 >= hostBox.x - 1 && e.x1 <= hostBox.x + hostBox.w + 1 && e.y0 >= hostBox.y - 1 && e.y1 <= hostBox.y + hostBox.h + 1) {
      var room = 2 * Math.min((core.x0 + core.x1) / 2 - hostBox.x, hostBox.x + hostBox.w - (core.x0 + core.x1) / 2) - 2, roomY = 2 * Math.min((core.y0 + core.y1) / 2 - hostBox.y, hostBox.y + hostBox.h - (core.y0 + core.y1) / 2) - 2;
      wf = Math.min(wf, room); wm = Math.min(wm, room); hf = Math.min(hf, roomY); hm = Math.min(hm, roomY);
    }
    // a crop a little narrower than usual is better than one that is cut through a neighbour or off the piece's middle; never a sliver
    if (w < wf) c += 5000 * (wf - w);
    if (w < wm) c += 2 * (wm - Math.max(w, wf) + (w < wf ? wf - w : 0));
    if (ht < hf) c += 5000 * (hf - ht);
    if (ht < hm) c += 2 * (hm - Math.max(ht, hf));
    // a crop is no wider than it needs to be (a neighbour's whole text is not taken in), and the piece sits in the middle of it
    if (w > 300) c += 3 * (w - 300);
    var wl = Math.max(330, core.x1 - core.x0 + 80);
    if (w > wl) c += 200 * (w - wl);
    // up and down the piece sits between its own middle and the middle of it with the context added above it
    var cyA = (core.y0 + core.y1) / 2, cyB = (Math.min(core.y0, ctxY0) + core.y1) / 2;
    // a neighbour taken in whole that ends at the crop's far edge (a note under the piece, longer than it) is why the piece sits off the middle: the crop is not held to the middle for it
    var holdX = near.some(function (b) {
      var oy = Math.min(e.y1, b.y + b.h) - Math.max(e.y0, b.y);
      // one stacked with the piece (it shares part of its width: a note under a label)
      if (!(b.x < core.x1 && b.x + b.w > core.x0)) return false;
      // a note or label, not a control much taller than the piece (one of those that only reaches into the crop is cut, not held)
      if (b.h > 2 * (core.y1 - core.y0) + 8) return false;
      return oy > 1 && ((b.x + b.w > core.x1 + 1 && b.x >= e.x0 - 1 && b.x + b.w <= e.x1 + 1 && b.x + b.w >= e.x1 - 6) || (b.x + b.w <= core.x0 + 1 && b.x >= e.x0 - 1 && b.x <= e.x0 + 6));
    });
    var dx = holdX ? -4 : Math.abs((e.x0 + e.x1) / 2 - (core.x0 + core.x1) / 2) - 4, dy = Math.max(Math.min(cyA, cyB) - (e.y0 + e.y1) / 2, (e.y0 + e.y1) / 2 - Math.max(cyA, cyB), 0) - 4;
    if (dx > 0) c += 1.0 * dx * dx;
    if (dx > 7) c += 500 * (dx - 7);
    if (dy > 0) c += 1.0 * dy * dy;
    var idx = overlapping(e);
    for (var n = 0; n < idx.length; n++) {
      var b = near[idx[n]];
      var ox = Math.min(e.x1, b.x + b.w) - Math.max(e.x0, b.x), oy = Math.min(e.y1, b.y + b.h) - Math.max(e.y0, b.y);
      if (ox <= 1 || oy <= 1) continue;
      var inside = b.x >= e.x0 - 1 && b.y >= e.y0 - 1 && b.x + b.w <= e.x1 + 1 && b.y + b.h <= e.y1 + 1;
      var holds = b.x <= e.x0 + 1 && b.y <= e.y0 + 1 && b.x + b.w >= e.x1 - 1 && b.y + b.h >= e.y1 - 1;
      if (inside || holds || meet[idx[n]]) continue;
      var d = Math.min(ox, oy);
      c += d <= 5 ? 3 * d * d : 75 + 400 * (d - 5);
    }
    return c;
  }
  // how far a box is from the gate: the deepest cut into a neighbour past the margin, or the width past what a crop may take in
  function worst(t) {
    var w = 0, wl = Math.max(330, core.x1 - core.x0 + 80);
    if (t.x1 - t.x0 > wl) w = t.x1 - t.x0 - wl;
    near.forEach(function (b) {
      var ox = Math.min(t.x1, b.x + b.w) - Math.max(t.x0, b.x), oy = Math.min(t.y1, b.y + b.h) - Math.max(t.y0, b.y);
      if (ox <= 1 || oy <= 1) return;
      var inside = b.x >= t.x0 - 1 && b.y >= t.y0 - 1 && b.x + b.w <= t.x1 + 1 && b.y + b.h <= t.y1 + 1;
      var holds = b.x <= t.x0 + 1 && b.y <= t.y0 + 1 && b.x + b.w >= t.x1 - 1 && b.y + b.h >= t.y1 - 1;
      if (!inside && !holds) w = Math.max(w, Math.min(ox, oy) - 5);
    });
    return w;
  }
  var e = { x0: reg.x, y0: reg.y, x1: reg.x + reg.w, y1: reg.y + reg.h };
  // an edge may sit anywhere from the piece's own edge (with a little air) out to a neighbour's edge
  function cands(key) {
    var out = [];
    var lo = key === 'x0' || key === 'y0', horiz = key === 'x0' || key === 'x1';
    var c0 = horiz ? core.x0 : core.y0, c1 = horiz ? core.x1 : core.y1, limit = horiz ? W : H;
    var floor = lo ? c0 - 3 : c1 + 3;
    var add = function (v) { v = Math.max(0, Math.min(limit, v)); if (lo ? v <= floor : v >= floor) out.push(v); };
    add(e[key]); add(lo ? c0 - 4 : c1 + 4); add(lo ? c0 - PAD : c1 + PAD); add(lo ? 0 : limit);
    var opp = horiz ? (lo ? e.x1 : e.x0) : (lo ? e.y1 : e.y0);
    if (horiz) add(lo ? opp - MIN_W : opp + MIN_W); else add(lo ? opp - tall : opp + tall);
    // the edge of a crop of the least width that has the piece in its middle
    if (horiz) add((c0 + c1) / 2 + (lo ? -MIN_W / 2 : MIN_W / 2));
    // the edge that centres the piece against the opposite one
    add(c0 + c1 - opp);
    near.forEach(function (b) {
      var a = horiz ? b.x : b.y, z = horiz ? b.x + b.w : b.y + b.h;
      // an edge may also run a little into a neighbour (within the margin a crop is allowed to cut one by), which keeps a crop short of taking in a wide neighbour's whole width
      add(a); add(z); add(a + 4); add(z - 4);
    });
    return out;
  }
  function descend() {
  for (var round = 0; round < 6; round++) {
    var moved = false;
    ['x0', 'x1', 'y0', 'y1'].forEach(function (key) {
      var best = e[key], bc = cost(e);
      cands(key).forEach(function (v) {
        var t = { x0: e.x0, y0: e.y0, x1: e.x1, y1: e.y1 }; t[key] = v;
        var tc = cost(t);
        if (tc < bc - 0.01) { bc = tc; best = v; }
      });
      if (best !== e[key]) { e[key] = best; moved = true; }
    });
    // both edges of an axis together: a neighbour cut on one side is cleared by moving the far edge too, which no single edge step shows as cheaper
    // (or the piece sits well off the middle, which only moving both edges together mends when one edge is held by a neighbour's edge)
    var offMid = Math.abs((e.x0 + e.x1) / 2 - (core.x0 + core.x1) / 2) > 7;
    if (worst(e) > 0 || offMid) ['x', 'y'].forEach(function (ax) {
      var k0 = ax + '0', k1 = ax + '1', lo = cands(k0), hi = cands(k1), c0 = ax === 'x' ? core.x0 : core.y0, c1 = ax === 'x' ? core.x1 : core.y1, lim2 = ax === 'x' ? W : H;
      // the edges that centre the piece against each edge chosen
      lo.slice().forEach(function (v) { var m = Math.min(lim2, Math.max(0, c0 + c1 - v)); if (m >= c1 + 3) hi.push(m); });
      hi.slice().forEach(function (v) { var m = Math.min(lim2, Math.max(0, c0 + c1 - v)); if (m <= c0 - 3) lo.push(m); });
      // only edges a crop could use: within the widest crop's reach of the piece, each once
      var near0 = function (v) { return v >= c0 - 340 && v <= c1 + 340; };
      var uniq = function (a) { var seen = {}; return a.filter(function (v) { v = Math.round(v * 2); if (seen[v] || !near0(v / 2)) return false; seen[v] = 1; return true; }); };
      lo = uniq(lo); hi = uniq(hi);
      var cur = cost(e), bl = e[k0], bh = e[k1];
      lo.forEach(function (a) { hi.forEach(function (z) {
        if (z <= a) return;
        var t = { x0: e.x0, y0: e.y0, x1: e.x1, y1: e.y1 }; t[k0] = a; t[k1] = z;
        var tc = cost(t);
        if (tc < cur - 0.01) { cur = tc; bl = a; bh = z; }
      }); });
      if (bl !== e[k0] || bh !== e[k1]) { e[k0] = bl; e[k1] = bh; moved = true; }
    });
    // taking a cut piece in whole needs more than one edge to move at once, which no single edge step shows as cheaper
    var bc2 = cost(e);
    // or the same size with the piece in its middle: an edge held by a neighbour's edge keeps the single steps from getting there
    var mx = (core.x0 + core.x1) / 2, hw = Math.max(MIN_W, e.x1 - e.x0) / 2;
    var cen = { x0: Math.max(0, mx - hw), y0: e.y0, x1: Math.min(W, mx + hw), y1: e.y1 };
    var cc = cost(cen);
    if (cc < bc2 - 0.01) { e = cen; bc2 = cc; moved = true; }
    near.forEach(function (b) {
      var t = { x0: Math.min(e.x0, b.x), y0: Math.min(e.y0, b.y), x1: Math.max(e.x1, b.x + b.w), y1: Math.max(e.y1, b.y + b.h) };
      var tc = cost(t);
      if (tc < bc2 - 0.01) { e = t; bc2 = tc; moved = true; }
      // or it is cut away: the edge facing it moves to its far side and the opposite edge makes up the size
      var outs = [
        { x0: b.x + b.w, y0: e.y0, x1: Math.max(e.x1, b.x + b.w + MIN_W), y1: e.y1 },
        { x0: Math.min(e.x0, b.x - MIN_W), y0: e.y0, x1: b.x, y1: e.y1 },
        { x0: e.x0, y0: b.y + b.h, x1: e.x1, y1: Math.max(e.y1, b.y + b.h + tall) },
        { x0: e.x0, y0: Math.min(e.y0, b.y - tall), x1: e.x1, y1: b.y },
      ];
      outs.forEach(function (o) {
        if (o.x0 < 0 || o.y0 < 0 || o.x1 > W || o.y1 > H || o.x0 > core.x0 + 3 || o.y0 > core.y0 + 3 || o.x1 < core.x1 - 3 || o.y1 < core.y1 - 3) return;
        var oc = cost(o);
        if (oc < bc2 - 0.01) { e = o; bc2 = oc; moved = true; }
      });
    });
    if (!moved) break;
  }
  }
  var start = { x0: e.x0, y0: e.y0, x1: e.x1, y1: e.y1 };
  descend();
  // or the crop starts drawn inside the control the piece sits in (a row, a pill), centred on the piece, as far out as the crop reached and the control's room on its nearer side allows: the search from there reaches boxes the first never gets to, as a cut piece is cleared on both axes at once
  if (hostBox) {
    var first = e, firstCost = cost(e), hb = hostBox, cxx = (core.x0 + core.x1) / 2, cyy = (core.y0 + core.y1) / 2;
    var hx = Math.min(cxx - hb.x, hb.x + hb.w - cxx, Math.max(cxx - start.x0, start.x1 - cxx)), hy = Math.min(cyy - hb.y, hb.y + hb.h - cyy, Math.max(cyy - start.y0, start.y1 - cyy, tall / 2));
    e = { x0: cxx - hx, y0: cyy - hy, x1: cxx + hx, y1: cyy + hy };
    descend();
    if (cost(e) >= firstCost - 0.01) e = first;
  }
  // never past the picture, whatever a piece reaches
  e.x0 = Math.max(0, e.x0); e.y0 = Math.max(0, e.y0); e.x1 = Math.min(W, e.x1); e.y1 = Math.min(H, e.y1);
  reg = { x: e.x0, y: e.y0, w: e.x1 - e.x0, h: e.y1 - e.y0 };
  return reg;
}`;

const SETUP = String.raw`
(async function () {
  var data = JSON.parse(document.getElementById('data').textContent);
  var NS = 'http://www.w3.org/2000/svg', PAD = ${CROP.PAD}, MIN_W = ${CROP.MIN_W}, MIN_H = ${CROP.MIN_H}, BACKDROP = '#111113';
  var P = {
    higher: 'M12 19V5M6 11l6-6 6 6', lower: 'M12 5v14M6 13l6 6 6-6', right: 'M5 12h14M13 6l6 6-6 6',
    left: 'M19 12H5M11 6l-6 6 6 6', wider: 'M8 7l-5 5 5 5M16 7l5 5-5 5', narrower: 'M3 7l5 5-5 5M21 7l-5 5 5 5',
    taller: 'M7 8l5-5 5 5M7 16l5 5 5-5', shorter: 'M8 4l4 4 4-4M8 20l4-4 4 4',
    bigger: 'M3 19L9 5l6 14M5.5 14h7M19 5v8M16 8l3-3 3 3', smaller: 'M3 19L9 5l6 14M5.5 14h7M19 13v-8M16 10l3 3 3-3',
    bolder: 'M7 4h6a4 4 0 010 8H7zM7 12h7a4 4 0 010 8H7z', lighter: 'M7 4h6a4 4 0 010 8H7zM7 12h7a4 4 0 010 8H7z',
    font: 'M5 5h14M12 5v14M9 19h6', color: 'M12 3a9 9 0 100 18 9 9 0 000-18zM12 3v18', fill: 'M5 5h14v14H5z',
    border: 'M5 5h14v14H5z', rounder: 'M5 19V10a5 5 0 015-5h9', squarer: 'M5 19V5h14', box: 'M5 5h14v14H5z'
  };
  var UNDO = 'M9 14L4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11', CHECK = 'M5 12.25l4.5 4.5L19 7.25', CHEV = 'M6 9l6 6 6-6';
  function icon(path, s) {
    return '<svg viewBox="0 0 24 24" width="' + s + '" height="' + s + '" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + path + '"/></svg>';
  }
  function h(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }
  function el(name, attrs, parent) {
    var e = document.createElementNS(NS, name);
    for (var k in attrs) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  }
  function flat(e) { return e; }
  function f1(n) { return String(Math.round(n * 10) / 10); }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

  // ---- colours for a text that is hard to read: the same maths as contrast-math.ts (a test holds the two together) ----
  function lum(hex) { var n = parseInt(hex.slice(1), 16), c = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(function (v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; }
  function ratioOf(a, b) { var x = lum(a), y = lum(b); return Math.round((Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05) * 100) / 100; }
  function mixHex(a, b, t) {
    var n = parseInt(a.slice(1), 16), m = parseInt(b.slice(1), 16), out = '#';
    [16, 8, 0].forEach(function (s) { var u = (n >> s) & 255, w = (m >> s) & 255; out += ('0' + Math.max(0, Math.min(255, Math.round(u * (1 - t) + w * t))).toString(16)).slice(-2); });
    return out;
  }
  function firstStep(at, bg, need) { for (var k = 0; k <= 255; k++) if (ratioOf(at(k / 255), bg) >= need) return k; return null; }
  function offers(fg, bg, need, fade) {
    var out = [], faded = fade < 1;
    var at = faded ? function (t) { return mixHex(bg, fg, t); } : function (t) { return mixHex(fg, lum(bg) > 0.18 ? '#000000' : '#ffffff', t); };
    var k = firstStep(at, bg, need);
    if (k === null) return out;
    [k, k + (255 - k) / 3, k + 2 * (255 - k) / 3].forEach(function (s) {
      var hex = at(s / 255), o = { hex: hex, ratio: ratioOf(hex, bg) };
      if (faded) o.opacity = Math.round(s / 255 * 100) / 100;
      // a mix between two hues can dip again, so a stronger step may no longer pass
      if (o.ratio >= need) out.push(o);
    });
    return out;
  }
  window.__reviewOffers = offers;
  var picked = {};
  // the line under a finding about colour: where its ratio stands (the pick's, once there is one)
  function tailOf(p) {
    var c = p.contrast, hex = picked[p.key];
    return hex ? ' on ' + c.bg + ', with your pick: ' + ratioOf(hex, c.bg) + ' to 1 (needs ' + c.need + ')' : ' on ' + c.bg + ', ' + c.ratio + ' to 1 (needs ' + c.need + ')';
  }
  function refreshPicks() {
    Array.prototype.forEach.call(document.querySelectorAll('[data-pick]'), function (hb) {
      var p = hb.pickPart;
      if (!p) return;
      var row = hb.closest('.lr'), hex = picked[p.key] || p.contrast.fg;
      row.querySelector('.ctail').textContent = tailOf(p).trim();
      hb.firstChild.style.background = hex;
    });
  }
  // a panel of colours to pick from, each shown as the real text on the real background, opening under the row it belongs to (it never floats over the next card)
  function pickColour(p) {
    var old = document.getElementById('pick');
    if (old) old.remove();
    var c = p.contrast, list = offers(c.fg, c.bg, c.need, c.fade);
    var box = h('div', 'ask inl pick');
    box.id = 'pick';
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', 'Pick a colour that reads');
    box.appendChild(h('p', '', list.length ? (c.fade < 1 ? 'This text is faded on purpose. Pick the opacity that still reads (needs ' + c.need + ' to 1).' : 'Pick a colour that reads (needs ' + c.need + ' to 1).') : 'No colour reaches ' + c.need + ' to 1 on this background: change the background.'));
    list.forEach(function (o, i) {
      var b = h('button', 'opt');
      b.type = 'button';
      b.setAttribute('aria-pressed', String(picked[p.key] === o.hex));
      b.innerHTML = '<span class="smp" style="background:' + c.bg + ';color:' + o.hex + '">' + esc(c.sample) + '</span><span class="oi"><b>' + o.ratio + ' to 1</b>' + o.hex + (o.opacity !== undefined ? ', ' + Math.round(o.opacity * 100) + '% opacity' : '') + (i === 0 && c.fade < 1 ? ', the dimmest that passes' : '') + '</span>';
      b.addEventListener('click', function () { picked[p.key] = o.hex; save(); box.remove(); refreshPicks(); });
      box.appendChild(b);
    });
    var close = h('button', 'btn sec', 'Close');
    close.type = 'button';
    close.addEventListener('click', function () { box.remove(); });
    var row = h('div', 'askrow'); row.appendChild(close); box.appendChild(row);
    var hx0 = document.querySelector('[data-pick="' + p.key + '"]'), rw = hx0 && hx0.closest('.lr');
    if (rw) rw.parentNode.insertBefore(box, rw.nextSibling); else document.body.appendChild(box);
  }
  // ---- choices: key -> 'fix' (match the mock) | 'skip' (accept the build) ----
  var choice = {}, marks = [], allKeys = [], ref = null;
  var done = document.getElementById('done'), msg = document.getElementById('donemsg');
  function paint() {
    // a group redraws its buttons, so the ones no longer on the page are dropped
    marks = marks.filter(function (m) { return document.body.contains(m.el); });
    marks.forEach(function (m) {
      m.el.setAttribute('aria-pressed', m.keys.length && m.keys.every(function (k) { return choice[k] === m.kind; }) ? 'true' : 'false');
      if (m.row) m.row.classList.toggle('skipped', choice[m.keys[0]] === 'skip');
    });
  }
  function save() { if (ref) ref.set({ choices: choice, picked: picked, done: false }).catch(function () {}); }
  function apply(keys, kind) {
    var on = !keys.every(function (k) { return choice[k] === kind; });
    keys.forEach(function (k) { choice[k] = on ? kind : ''; });
    paint(); save();
  }
  // the same difference shown elsewhere (the same way, the same amount): offer to settle those too
  function offerSame(p, kind, anchorRow) {
    var old = document.getElementById('ask');
    if (old) old.remove();
    if (choice[p.key] !== kind) return;
    var same = [];
    data.states.forEach(function (st) { st.units.forEach(function (u) { u.items.forEach(function (it) { it.parts.forEach(function (q) {
      if (q !== p && q.dir === p.dir && q.amount === p.amount && choice[q.key] !== kind) same.push(q);
    }); }); }); });
    if (!same.length) return;
    var box = h('div', 'ask inl'), say = h('p', '', same.length + ' more ' + (same.length === 1 ? 'place has' : 'places have') + ' the same difference (' + p.label + ', ' + p.amount.replace(/ → /g, ' to ') + '). ' + (kind === 'fix' ? 'Match the mock' : 'Accept the build') + ' there too?');
    box.id = 'ask';
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', 'Apply to the same difference elsewhere');
    var yes = h('button', 'btn done', 'Yes, all ' + same.length), no = h('button', 'btn sec', 'Just this one');
    yes.type = 'button'; no.type = 'button';
    yes.addEventListener('click', function () { same.forEach(function (q) { choice[q.key] = kind; }); paint(); save(); box.remove(); });
    no.addEventListener('click', function () { box.remove(); });
    box.appendChild(say); var row = h('div', 'askrow'); row.appendChild(no); row.appendChild(yes); box.appendChild(row);
    // under the line it is about, never over the next one
    // after the last row of its list it goes after the list, so the list's rows still fill it edge to edge
    if (anchorRow && anchorRow.parentNode) {
      var host = anchorRow.parentNode;
      if (!anchorRow.nextSibling && host.classList.contains('list') && host.parentNode) host.parentNode.insertBefore(box, host.nextSibling);
      else host.insertBefore(box, anchorRow.nextSibling);
    } else document.body.appendChild(box);
  }
  // the pair of buttons that sets every key in a scope
  function pair(keys, what, cls, noun) {
    var g = h('div', cls);
    [['fix', 'Match mock', UNDO], ['skip', 'Accept build', CHECK]].forEach(function (b) {
      var bt = h('button', 'fa');
      bt.type = 'button';
      bt.innerHTML = icon(b[2], 16) + b[1] + (keys.length > 1 ? ': all ' + keys.length + (noun ? ' ' + noun : '') : '');
      // the name starts with the words it shows
      bt.setAttribute('aria-label', bt.textContent + ' in ' + what);
      // the same pair is shown in many places: named, so the lint holds every one of them to one placement
      bt.setAttribute('data-lint-key', b[0] === 'fix' ? 'match-mock' : 'accept-build');
      bt.addEventListener('click', function () { apply(keys, b[0]); });
      marks.push({ el: bt, keys: keys, kind: b[0] });
      g.appendChild(bt);
    });
    return g;
  }

  // ---- pictures ----
  // one box for a part, in one set of coordinates: the union of where the mock has it and where the build has it (and what sits just above it, for a height), drawn on both pictures at one scale
  // worked out once when the page is written (page.ts, "reg" on each item, for the boxes the page draws as it opens); a box it lacks (a crop made taller to be readable) is worked out here
  function region(st, it, only, minHigh) {
    var pre = !minHigh && it.reg && it.reg[only || 'both'];
    return pre ? { x: pre.x, y: pre.y, w: pre.w, h: pre.h } : regionOf(st, it, only, minHigh);
  }
  ${REGION}
  window.__reviewRegion = function (i, u, it, only) { return region(data.states[i], data.states[i].units[u].items[it], only); };
  function crop(st, side, reg, z) {
    var sz = st.size[side], e = h('span', 'crop');
    // the box is the same on both pictures: where this picture ends, the hatching of "no picture here" shows
    var w = Math.round(reg.w * z), ht = Math.round(reg.h * z);
    // the picture sits on the app's own dark page colour, so a transparent pixel of the screenshot (the page behind it) is not read as "no picture here"; only beyond the picture's edge is hatched
    // a picture shorter than its screen has lost its top (a mock's frame cropped off): it sits at the bottom, where the items it was measured with are
    var nat = (st.shown && st.shown[side]) || sz, lost = Math.max(0, sz[1] - nat[1]);
    var pos = Math.round(-reg.x * z) + 'px ' + Math.round((lost - reg.y) * z) + 'px', pic = Math.ceil(nat[0] * z) + 'px ' + Math.ceil(nat[1] * z) + 'px';
    e.style.cssText = 'width:' + w + 'px;height:' + ht + 'px;background-image:url(' + st.files[side] + '),linear-gradient(' + BACKDROP + ',' + BACKDROP + '),repeating-linear-gradient(135deg,#3a3a3c 0 5px,#2c2c2e 5px 10px);background-repeat:no-repeat,no-repeat,repeat;background-size:' + pic + ',' + pic + ',auto;background-position:' + pos + ',' + pos + ',0 0';
    var s = el('svg', { viewBox: '0 0 ' + w + ' ' + ht }, e);
    e.svg = s; e.reg = reg; e.z = z; e.side = side;
    return e;
  }
${ZOOM_CLIENT}
  // a label for a measure: a leader from it ends on the thing it measures, with a dot, so no label stands alone
  function pill(g, x, y, t, anchor, target) {
    var w = t.length * 6.4 + 12, bx = anchor === 'middle' ? x - w / 2 : anchor === 'end' ? x - w : x;
    if (target) {
      var px = Math.max(bx, Math.min(bx + w, target[0])), py = Math.max(y - 9, Math.min(y + 9, target[1]));
      if (Math.hypot(px - target[0], py - target[1]) > 3) el('line', { class: 'ln', x1: px, y1: py, x2: target[0], y2: target[1] }, g);
      el('circle', { class: 'dot', cx: target[0], cy: target[1], r: 3.5 }, g);
    }
    el('rect', { class: 'pill', x: bx, y: y - 9, width: w, height: 18, rx: 9 }, g);
    var tt = el('text', { class: 'tx', x: bx + w / 2, y: y + 4, 'text-anchor': 'middle' }, g);
    tt.textContent = t;
  }
  function arrow(g, x1, y1, x2, y2) {
    el('line', { class: 'ln', x1: x1, y1: y1, x2: x2, y2: y2 }, g);
    var a = Math.atan2(y2 - y1, x2 - x1);
    [[x1, y1, 0], [x2, y2, Math.PI]].forEach(function (e) {
      [0.5, -0.5].forEach(function (d) {
        el('line', { class: 'ln', x1: e[0], y1: e[1], x2: e[0] + 6 * Math.cos(a + e[2] + d), y2: e[1] + 6 * Math.sin(a + e[2] + d) }, g);
      });
    });
  }
  function blink(node) {
    node.classList.remove('go');
    void node.getBoundingClientRect();
    node.classList.add('go');
    node.addEventListener('animationend', function () { node.classList.remove('go'); }, { once: true });
  }
  // what each kind of difference draws on a picture, which blinks once and goes
  function annotate(c, it, p) {
    var s = c.side, b = it[s], reg = c.reg, z = c.z;
    var X = function (v) { return (v - reg.x) * z; }, Y = function (v) { return (v - reg.y) * z; };
    var old = c.svg.querySelector('.an');
    if (old) old.remove();
    var g = el('g', { class: 'an' }, c.svg), nums = (p.amount.match(/-?\d+(\.\d+)?/g) || []).map(Number);
    var box = function () { el('rect', { class: 'hl', x: X(b.x) - 3, y: Y(b.y) - 3, width: b.w * z + 6, height: b.h * z + 6, rx: 6 }, g); };
    if (p.dir === 'higher' || p.dir === 'lower') {
      var a = it.above && it.above[s];
      if (a) {
        var ya = Y(a.y + a.h), yb = Y(b.y), x = X(b.x + Math.min(b.w, 60) / 2);
        [ya, yb].forEach(function (yy) { el('line', { class: 'ln dash', x1: X(b.x) - 4, y1: yy, x2: X(b.x + b.w) + 4, y2: yy }, g); });
        arrow(g, x, ya, x, yb);
        pill(g, x + 14, (ya + yb) / 2, f1(b.y - (a.y + a.h)) + 'px', 'start', [x, (ya + yb) / 2]);
      } else box();
    } else if (p.dir === 'shorter' || p.dir === 'taller') {
      var inside = X(b.x + b.w) + 66 > reg.w * z, xs = inside ? X(b.x + b.w) - 14 : X(b.x + b.w) + 10;
      [Y(b.y), Y(b.y + b.h)].forEach(function (yy) { el('line', { class: 'ln dash', x1: X(b.x) - 4, y1: yy, x2: inside ? X(b.x + b.w) + 4 : xs + 6, y2: yy }, g); });
      arrow(g, xs, Y(b.y), xs, Y(b.y + b.h));
      pill(g, inside ? xs - 14 : xs + 14, Y(b.y + b.h / 2), f1(b.h) + 'px', inside ? 'end' : 'start', [xs, Y(b.y + b.h / 2)]);
    } else if (p.dir === 'wider' || p.dir === 'narrower') {
      var yw = Y(b.y + b.h) + 8;
      [X(b.x), X(b.x + b.w)].forEach(function (xx) { el('line', { class: 'ln dash', x1: xx, y1: Y(b.y) - 4, x2: xx, y2: yw + 4 }, g); });
      arrow(g, X(b.x), yw, X(b.x + b.w), yw);
      pill(g, X(b.x + b.w / 2), yw + 20, f1(b.w) + 'px', 'middle', [X(b.x + b.w / 2), yw]);
    } else if ((p.dir === 'left' || p.dir === 'right') && it[s === 'mock' ? 'build' : 'mock']) {
      var o = it[s === 'mock' ? 'build' : 'mock'], yl = Y(Math.min(b.y, o.y)) - 6;
      // on its own box (the two pictures are cut round their own piece): its place, and the other picture's beside it in words
      if (c.apart) {
        el('line', { class: 'ln dash', x1: X(b.x), y1: Y(b.y) - 10, x2: X(b.x), y2: Y(b.y + b.h) + 4 }, g);
        pill(g, X(b.x), Y(b.y) - 22, 'x ' + f1(b.x) + ' (' + (s === 'mock' ? 'build' : 'mock') + ' ' + f1(o.x) + ')', 'start', [X(b.x), Y(b.y) - 10]);
      } else {
      [X(b.x), X(o.x)].forEach(function (xx) { el('line', { class: 'ln dash', x1: xx, y1: yl - 4, x2: xx, y2: Y(b.y + b.h) + 4 }, g); });
      if (Math.abs(X(b.x) - X(o.x)) > 3) arrow(g, X(o.x), yl, X(b.x), yl);
      pill(g, X(b.x), yl - 16, 'x ' + f1(b.x), 'middle', [X(b.x), yl]);
      }
    } else if (p.dir === 'squarer' || p.dir === 'rounder') {
      // the corner's own curve, drawn over the picture's corner so the two radii can be compared
      var rr = nums[s === 'mock' ? 0 : 1] || 0, rad = Math.max(10, rr * z), sq = rad + 6;
      // each of the four corners gets a highlighted square and its curve, so it is clear what is measured
      [[0, 0], [1, 0], [0, 1], [1, 1]].forEach(function (k) {
        var cx = k[0] ? X(b.x + b.w) : X(b.x), cy = k[1] ? Y(b.y + b.h) : Y(b.y);
        el('rect', { class: 'ln', x: k[0] ? cx - sq : cx - 2, y: k[1] ? cy - sq : cy - 2, width: sq + 2, height: sq + 2, rx: 4 }, g);
      });
      pill(g, X(b.x) + sq + 36, Y(b.y) + sq + 22, 'corners ' + rr + 'px', 'start', [X(b.x) + sq / 2, Y(b.y) + sq / 2]);
    } else if (p.dir === 'bigger' || p.dir === 'smaller') {
      box();
      pill(g, X(b.x), Y(b.y) - 16, (nums[s === 'mock' ? 0 : 1] === undefined ? '' : nums[s === 'mock' ? 0 : 1]) + 'px text', 'start', [X(b.x + Math.min(b.w, 40) / 2), Y(b.y)]);
    } else box();
    blink(g);
  }

  // an amount in words, with a swatch for each colour in it
  function amountHtml(a) {
    var hex = a.match(/#[0-9a-f]{6}/gi);
    if (!hex) return esc(a).replace(/ → /g, ' <span class="arr">→</span> ');
    return hex.map(function (c) { return '<i class="sw" style="background:' + c + '"></i>' + c; }).join('<span class="arr hx">→</span>');
  }

  function keysOfPart(p) { return [p.key]; }
  var MOVE = { higher: 'higher', lower: 'lower', left: 'further left', right: 'further right' }, FOLD = 8;
  // a failure text (see failedText in page.ts): a heading for each place, a bullet for each difference, a list of more than eight folded under its header, never cut
  function failedHtml(text) {
    function row(line) {
      var mark = line.slice(0, 2), cls = mark === '@ ' ? 'fl fh' : mark === '> ' ? 'fl fp' : mark === '- ' ? 'fl fb' : 'fl';
      var body = mark === '@ ' || mark === '> ' ? line.slice(2) : mark === '- ' ? '\u2022 ' + line.slice(2) : line;
      return '<span class="' + cls + '">' + esc(body) + '</span>';
    }
    var blocks = [];
    text.split('\n').forEach(function (line) {
      var m = /^(.+) \((\d+)\)$/.exec(line) || /^((\d+) differences)$/.exec(line);
      if (m) blocks.push({ head: m[1], n: Number(m[2]), rest: [] });
      else if (blocks.length && /^[@>-] /.test(line)) blocks[blocks.length - 1].rest.push(line);
      else blocks.push({ head: line, n: 0, rest: [] });
    });
    return blocks.map(function (b) {
      var head = b.rest.length || b.n ? (/differences$/.test(b.head) ? b.head : b.head + ' (' + b.n + ')') : b.head;
      if (!b.rest.length) return row(head);
      return b.n > FOLD ? '<span class="fl"><details class="fold"><summary>' + esc(head) + '</summary>' + b.rest.map(row).join('') + '</details></span>' : row(head) + b.rest.map(row).join('');
    }).join('');
  }

`;

/**
 * Sticky mock and build panels, blinking boxes and lines at differences. "Match mock" and "Accept
 * build" choices persist in the artifact db (`review/choices`), though the page works without it.
 */
export const CLIENT = SETUP + CLIENT_STATE;
