// The second part of the review page's script (page-client.ts): one state, then the whole page.

export const CLIENT_STATE = String.raw`  // ---- one state ----
  function renderState(st) {
    var root = document.getElementById('state-' + st.name);
    var over = root.querySelector('.over'), units = root.querySelector('.units');
    var stKeys = [];
    st.units.forEach(function (u) { u.items.forEach(function (it) { it.parts.forEach(function (p) { keysOfPart(p).forEach(function (k) { stKeys.push(k); allKeys.push(k); }); }); }); });
    var ovZ = 0.4, ovCrops = {}, cards = [], cardKeys = [];
    // the whole screen comes first, with one pair of buttons for everything on it
    var ovh = h('div', 'ovh');
    ovh.appendChild(h('h2', '', 'Whole screen'));
    if (stKeys.length) ovh.appendChild(pair(stKeys, 'this screen', 'grp wide', 'differences'));
    over.appendChild(ovh);
    // the platform toggle and the picker of states go here, right under the heading (see showState)
    var tog = h('div', 'tog'); over.appendChild(tog);
    // where the feature is: choosing the state's tab outlines each region of it, on both pictures, once; choosing the same tab again outlines it again
    var feat = st.features || {};
    root.__flash = function () {
      ['mock', 'build'].forEach(function (s) {
        var c = ovCrops[s] && ovCrops[s].parentNode, old = c && c.querySelector('.feat');
        if (old) old.remove();
        if (!c || !(feat[s] || []).length) return;
        var g = el('g', { class: 'an feat' }, c);
        // each outline sits 2px outside its region but never past the picture: its edge is kept a stroke's half inside, so nothing is drawn off it
        var W = st.size[s][0] * ovZ, H = st.size[s][1] * ovZ;
        feat[s].forEach(function (f) {
          var x0 = Math.max(1, f.box.x * ovZ - 2), y0 = Math.max(1, f.box.y * ovZ - 2);
          var x1 = Math.min(W - 1, (f.box.x + f.box.w) * ovZ + 2), y1 = Math.min(H - 1, (f.box.y + f.box.h) * ovZ + 2);
          if (x1 > x0 && y1 > y0) el('rect', { class: 'hl', x: x0, y: y0, width: x1 - x0, height: y1 - y0, rx: 4 }, g);
        });
        g.addEventListener('animationend', function () { g.remove(); });
        blink(g);
      });
    };
    var sides = ['mock', 'build'].filter(function (s) { return st.files[s]; });
    if (sides.length) {
      var row = h('div', 'pair');
      var avail = (over.clientWidth || Math.min(window.innerWidth, 760) - 32) - 10 * (sides.length - 1);
      ovZ = Math.min(0.5, avail / sides.reduce(function (n, s) { return n + st.size[s][0]; }, 0));
      sides.forEach(function (s) {
        var f = h('figure'), c = crop(st, s, { x: 0, y: 0, w: st.size[s][0], h: st.size[s][1] }, ovZ);
        ovCrops[s] = el('rect', { class: 'loc', rx: 3 }, c.svg);
        f.appendChild(c);
        f.classList.add('tap');
        f.addEventListener('click', function () { openZoom(c); });
        f.appendChild(h('figcaption', '', (s === 'mock' ? 'Mock' : 'Build') + ' · whole screen'));
        row.appendChild(f);
      });
      over.appendChild(row);
    }
    function locate(it) {
      sides.forEach(function (s) {
        var b = it[s], r = ovCrops[s];
        if (!b) return;
        r.setAttribute('x', b.x * ovZ - 2); r.setAttribute('y', b.y * ovZ - 2);
        r.setAttribute('width', b.w * ovZ + 4); r.setAttribute('height', b.h * ovZ + 4);
        blink(r);
      });
    }
    st.units.forEach(function (u, ui) {
      var card = h('section', 'card'), cur = 0;
      if (u.depth) card.style.marginLeft = Math.min(u.depth, 3) * (window.innerWidth < 521 ? 10 : 18) + 'px';
      var ukeys = [];
      cardKeys[ui] = ukeys;
      u.items.forEach(function (it) { it.parts.forEach(function (p) { keysOfPart(p).forEach(function (k) { ukeys.push(k); }); }); });
      var head = h('div', 'hrow2');
      var hd = h('button', 'hd');
      hd.type = 'button';
      hd.setAttribute('aria-expanded', 'true');
      hd.appendChild(flat(h('h3', '', u.title), u.title));
      head.appendChild(hd);
      head.appendChild(pair(ukeys, u.title, 'grp'));
      var cv = h('button', 'cv'); cv.type = 'button'; cv.setAttribute('aria-label', 'Open or close ' + u.title); cv.innerHTML = icon(CHEV, 20); head.appendChild(cv);
      function toggle() { var sh = card.classList.toggle('shut'); hd.setAttribute('aria-expanded', String(!sh)); if (card.__more) card.__more.firstChild.textContent = sh ? 'Show details' : 'Hide details'; if (!sh) wholeTitles(card); }
      hd.addEventListener('click', toggle);
      cv.addEventListener('click', toggle);
      card.appendChild(head);
      // the component as a whole, mock beside build, always in view: its pieces and their differences are one tap down
      (function () {
        var side = ((units.clientWidth || (Math.min(window.innerWidth, 760) - 32)) - 36 - 14) / 2, regs = {}, wide = 0, tall = 0;
        ['mock', 'build'].forEach(function (s) {
          var bs = u.items.map(function (i) { return i[s]; }).filter(Boolean);
          if (!bs.length || !st.files[s]) return;
          var x0 = Math.min.apply(null, bs.map(function (b) { return b.x; })) - PAD, y0 = Math.min.apply(null, bs.map(function (b) { return b.y; })) - PAD;
          var x1 = Math.max.apply(null, bs.map(function (b) { return b.x + b.w; })) + PAD, y1 = Math.max.apply(null, bs.map(function (b) { return b.y + b.h; })) + PAD;
          x0 = Math.max(0, x0); y0 = Math.max(0, y0); x1 = Math.min(st.size[s][0], x1); y1 = Math.min(st.size[s][1], y1);
          regs[s] = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
          wide = Math.max(wide, regs[s].w); tall = Math.max(tall, regs[s].h);
        });
        if (!wide) return;
        // each side is cut round its own piece, at one scale: as large as half the card allows, and no taller than a screenful of phone
        var z = Math.min(2.2, side / wide, 240 / tall);
        var cp = h('div', 'pair comp');
        ['mock', 'build'].forEach(function (s) {
          var f = h('figure'), r = regs[s] || regs[s === 'mock' ? 'build' : 'mock'];
          if (regs[s]) {
            var c = crop(st, s, r, z);
            f.appendChild(c); f.classList.add('tap');
            f.addEventListener('click', function () { openZoom(c); });
          } else {
            var n = h('span', 'nopiece'); n.style.width = Math.round(r.w * z) + 'px'; n.style.minHeight = Math.round(r.h * z) + 'px';
            n.textContent = !st.files[s] ? 'No ' + s + ' picture was made for this screen.' : 'Not on the ' + s + '.';
            f.appendChild(n);
          }
          f.appendChild(h('figcaption', '', s === 'mock' ? 'Mock' : 'Build'));
          cp.appendChild(f);
        });
        card.appendChild(cp);
        var mb = h('button', 'more'); mb.type = 'button';
        mb.appendChild(document.createTextNode('Show details'));
        var cnt = u.items.reduce(function (n, i) { return n + i.parts.length; }, 0);
        if (cnt) mb.appendChild(h('span', 'mut', ' · ' + cnt + (cnt === 1 ? ' difference' : ' differences')));
        mb.addEventListener('click', toggle);
        card.__more = mb;
        card.appendChild(mb);
      })();
      // every section starts closed: a person opens what they came for
      card.classList.add('shut'); hd.setAttribute('aria-expanded', 'false');
      var body = h('div', 'body');
      if (u.note || u.parent) body.appendChild(h('p', 'mut why', [u.note, u.parent ? 'Inside ' + u.parent : ''].filter(Boolean).join(' · ')));
      card.appendChild(body);
      units.appendChild(card);
      cards.push(card);
      // the mock's piece and the build's, at one box and one scale; a side with no such piece shows the same place with nothing in it, or says in words why there is nothing to show
      function noPiece(s, it, reg, z) {
        var n = h('span', 'nopiece');
        n.style.width = Math.round(reg.w * z) + 'px'; n.style.minHeight = Math.round(reg.h * z) + 'px';
        n.textContent = !st.files[s] ? 'No ' + s + ' picture was made for this screen.' : 'This piece is outside the area the ' + s + ' covers.';
        return n;
      }
      function fill(pr, crops, it, body, p) {
        // a closed section has no width to read: the page's own (its gutters and the card's padding) stands in
        var avail = (body.clientWidth || (Math.min(window.innerWidth, 760) - 32 - 36)) - 14, reg, z, stack;
        // a small crop is read at 2x or more, a larger one at 1x or more: where two side by side would be smaller, the mock sits over the build
        var regs = {};
        // a piece on both pictures is read where it is on each, with its own neighbours: the two layouts differ, so one box over both would cut through a pill on one of them
        var apart = !!(it.mock && it.build);
        function layout(minHigh) {
          // each picture is cut round its own piece and its own neighbours: the two layouts differ (the mock's pills are not where the build's are), so one box over both would cut through a pill on one of them
          var here = it.mock && !it.build ? 'mock' : it.build && !it.mock ? 'build' : '';
          // a piece on one picture only: that picture is cut round it, and the other shows the same place
          if (here) { var own = region(st, it, here, minHigh); regs.mock = own; regs.build = own; }
          else if (apart) ['mock', 'build'].forEach(function (s) { regs[s] = region(st, it, s, minHigh); });
          else { var both = region(st, it, undefined, minHigh); regs.mock = both; regs.build = both; }
          reg = { x: 0, y: 0, w: Math.max(regs.mock.w, regs.build.w), h: Math.max(regs.mock.h, regs.build.h) };
          var side = avail / 2 / reg.w, want = reg.h < 100 || reg.w < 200 ? 2 : 1;
          // the mock and the build sit side by side, each as large as half the card allows: stacked, they are hard to compare
          stack = false;
          z = Math.min(2.2, Math.max(0.1, side));
        }
        layout(0);
        // a wide crop is shown small: it takes in more rows above and below until it is at least 48px tall as shown
        for (var tries = 0; tries < 3 && reg.h * z < 48; tries++) layout(Math.ceil(48 / z) + 8);
        pr.className = 'pair' + (stack ? ' stk' : '');
        pr.innerHTML = '';
        crops.length = 0;
        ['mock', 'build'].forEach(function (s) {
          var f = h('figure'), cap = s === 'mock' ? 'Mock' : 'Build';
          // the other picture's same place, when both cover the same area and the piece is only on one of them
          var shown = st.files[s] && (it[s] || !st.areas);
          if (shown) {
            var c = crop(st, s, regs[s], z);
            c.apart = apart;
            crops.push(c); f.appendChild(c); f.classList.add('tap');
            f.title = 'Show where this is on the whole screen';
            f.addEventListener('click', function () { locate(it); openZoom(c); });
            if (p && it[s]) annotate(c, it, p);
            if (!it[s]) cap += ': nothing here';
          } else f.appendChild(noPiece(s, it, regs[s], z));
          f.appendChild(h('figcaption', '', cap));
          pr.appendChild(f);
        });
      }
      function draw() {
        body.innerHTML = '';
        var it = u.items[cur], crops = [];
        var pr = h('div', 'pair');
        fill(pr, crops, it, body);
        var bar = h('div', 'segw');
        if (u.items.length > 1) {
          var seg = h('div', 'seg gr'), longest = Math.max.apply(null, u.items.map(function (x) { return x.name.length; })), avail = Math.max(120, (body.clientWidth || (Math.min(window.innerWidth, 760) - 32 - 36))), cols = Math.max(1, Math.min(u.items.length, Math.floor(avail / Math.min(avail, Math.max(96, Math.min(longest, 16) * 7.2 + 32)))));
          seg.style.gridTemplateColumns = 'repeat(' + cols + ',minmax(0,1fr))';
          u.items.forEach(function (x, i) {
            var b = h('button', /^\d+ \/ \d+$/.test(x.name) ? 'num' : '', x.name.replace(/^the icon in "(.*)"$/, '$1 icon'));
            b.type = 'button';
            b.setAttribute('aria-pressed', String(i === cur));
            b.addEventListener('click', function () {
              // the pictures above change height: keep this button where the finger is
              var top = b.getBoundingClientRect().top;
              cur = i; draw();
              var nb = body.querySelectorAll('.seg button')[i];
              if (nb) window.scrollBy(0, nb.getBoundingClientRect().top - top);
              locate(u.items[cur]);
            });
            seg.appendChild(b);
          });
          bar.appendChild(seg);
        }
        if (u.items.length > 1) body.appendChild(bar);
        body.appendChild(pr);
        var list = h('div', 'list');
        it.parts.forEach(function (p) {
          var r = h('div', 'lr');
          r.innerHTML = '<span class="di">' + icon(P[p.dir] || P.box, 16) + '</span><span class="tx"><b>' + esc(p.contrast ? 'Hard to read' : p.label) + '</b><span class="v">' + (MOVE[p.dir] && !p.whole && /^[\d.]+px$/.test(p.amount) ? esc(it.name + ' sits ' + p.amount + ' ' + MOVE[p.dir] + ' than in the mock') : amountHtml(p.amount)) + '</span></span><span class="pk"></span>';
          if (p.contrast) {
            // the line says the text's colour and where its ratio stands (the pick's once there is one); a round button beside the others opens the colours that would read
            var vv = r.querySelector('.v');
            vv.innerHTML = '';
            vv.appendChild(h('span', 'ctail', tailOf(p).trim()));
          }
          // the words are the row's button, not the row: a button may not hold the other buttons
          var tx = r.querySelector('.tx');
          tx.tabIndex = 0;
          tx.setAttribute('role', 'button');
          tx.setAttribute('aria-label', 'Show ' + p.label + ' on the pictures');
          var pk = r.querySelector('.pk');
          if (p.contrast) {
            var sb = h('button', 'ib swb');
            sb.type = 'button'; sb.setAttribute('data-pick', p.key); sb.pickPart = p;
            sb.setAttribute('aria-label', 'Pick a colour for ' + p.contrast.sample + ', now ' + p.contrast.fg);
            sb.innerHTML = '<i class="sw" style="background:' + p.contrast.fg + '"></i>';
            sb.addEventListener('click', function (e) { e.stopPropagation(); pickColour(p); });
            pk.appendChild(sb);
          }
          [['fix', 'Match the mock', UNDO], ['skip', 'Accept the build', CHECK]].forEach(function (b) {
            var bt = h('button', 'ib ' + b[0]);
            bt.type = 'button';
            bt.innerHTML = icon(b[2], 16);
            bt.setAttribute('aria-label', b[1] + ': ' + p.label);
            bt.addEventListener('click', function () { apply(keysOfPart(p), b[0]); offerSame(p, b[0], r); });
            marks.push({ el: bt, keys: keysOfPart(p), kind: b[0], row: b[0] === 'skip' ? r : undefined });
            pk.appendChild(bt);
          });
          var show = function () {
            fill(pr, crops, it, body, p);
            locate(it);
            // the picture moves into view only when it is not already (a tap on a finding must not scroll what is in sight)
            var pb = pr.getBoundingClientRect();
            if (pb.top < 0 || pb.bottom > window.innerHeight) pr.scrollIntoView({ behavior: 'smooth', block: 'start' });
          };
          r.addEventListener('click', function (e) { if (!e.target.closest('.ib')) show(); });
          r.addEventListener('keydown', function (e) { if ((e.key === 'Enter' || e.key === ' ') && e.target === tx) { e.preventDefault(); show(); } });
          list.appendChild(r);
        });
        body.appendChild(list);
        var cks = it.checks || u.checks, nofail = 0;
        (cks || []).forEach(function (c) { nofail += (c.failed || []).length; });
        if (cks && cks.some(function (c) { return c.n; })) {
          var ok = h('details', 'ok inner'), sm = flat(h('summary', '', nofail ? 'Checks: ' + nofail + ' to decide' : 'Checks: all pass'), 'checks');
          ok.appendChild(sm);
          ok.appendChild(checkList(cks));
          body.appendChild(ok);
        }
        paint();
      }
      draw();
    });
    // the parts of this screen as an outline: which group sits inside which, from the page's own nesting; each row has its own pair and count at the right
    var tree = root.querySelector('.tree');
    function outline(title, pick) {
      var ids = [];
      st.units.forEach(function (u, ui) { if (pick(u)) ids.push(ui); });
      if (!ids.length || st.units.length < 2) return;
      tree.appendChild(h('p', 'mut treeh', title));
      var tl = h('ul', 'tl');
      ids.forEach(function (ui) {
        var u = st.units[ui], li = h('li', 'trow'), b = h('button', 'tb');
        b.type = 'button';
        b.style.paddingLeft = (u.depth || 0) * 18 + 'px';
        b.appendChild(h('span', 'tn', u.title));
        if (u.note) b.appendChild(h('span', 'mut tw', u.note));
        b.addEventListener('click', function () { cards[ui].classList.remove('shut'); cards[ui].scrollIntoView({ behavior: 'smooth', block: 'start' }); });
        li.appendChild(b);
        li.appendChild(pair(cardKeys[ui], u.title, 'grp'));
        tl.appendChild(li);
      });
      tree.appendChild(tl);
    }
  }
  // each check with its rules, a mark for each, and the pieces that failed it
  function checkList(cks) {
    var ul = h('ul', 'rl');
    cks.forEach(function (c) {
      if (!c.n) return;
      var li = h('li'), bad = c.failed && c.failed.length;
      li.innerHTML = '<div class="rh"><span class="tick' + (bad ? ' bad' : '') + '"></span>' + esc(c.label) + '</div><ul class="sr">' + (c.rules || []).map(function (r) { return '<li><span class="mk' + (r.failedText ? ' bad' : '') + '">' + (r.failedText ? '×' : '✓') + '</span><span>' + esc(r.text) + (r.failedText ? '<span class="no">Failed: ' + failedHtml(r.failedText) + '</span>' : '') + '</span></li>'; }).join('') + '</ul>';
      ul.appendChild(li);
    });
    return ul;
  }
  data.states.forEach(renderState);
  // trimmed text has a fractional height, and a title that wraps has more of it: whole pixels keep what is under it on a whole pixel
  // how many lines a piece of words runs over, and one line's height
  function wrappedLines(el) {
    var rg = document.createRange(), tops = {}, n = 0, lh = 0;
    rg.selectNodeContents(el);
    Array.prototype.forEach.call(rg.getClientRects(), function (q) { if (q.width && !tops[Math.round(q.top)]) { tops[Math.round(q.top)] = 1; n++; lh = q.height; } });
    return { n: n, h: lh };
  }
  // the lines of words in a row: its label and its measurement, and one line's height
  function linesOf(row) {
    var n = 0, h = 0;
    Array.prototype.forEach.call(row.querySelectorAll('b,.v'), function (e) { var w = wrappedLines(e); n += w.n; h = Math.max(h, w.h); });
    return { n: n, h: h };
  }
  // over the whole page, or one section just opened (only its rows change: a pass over every row read
  // each one's height after the last one's was set, a layout of the whole page each time, and opening
  // every section that way took 8 seconds on a page of 12 states)
  function wholeTitles(root) {
    var within = root && root.querySelectorAll ? root : document;
    Array.prototype.forEach.call(within.querySelectorAll('.hd h3, .lr b'), function (t) {
      t.style.height = '';
      var r = t.getBoundingClientRect().height;
      if (r) t.style.height = Math.round(r) + 'px';
    });
    // a row is a whole, even number of pixels tall, so what it centres (a 32px button, a line) lands on a whole pixel
    Array.prototype.forEach.call(within.querySelectorAll('.lr'), function (row) {
      var tx = row.querySelector('.tx');
      row.style.minHeight = '';
      if (tx) tx.style.minHeight = '';
      var h = row.getBoundingClientRect().height, bw = parseFloat(getComputedStyle(row).borderTopWidth) || 0;
      if (!h) return;
      var inner = 2 * Math.ceil((h - bw) / 2);
      row.style.minHeight = inner + bw + 'px';
      // and its text block is as odd or even as the row's inside, so centring it leaves a whole pixel each side
      if (tx) {
        var th = Math.ceil(tx.getBoundingClientRect().height), room = inner - 2 * (parseFloat(getComputedStyle(row).paddingTop) || 0);
        tx.style.minHeight = ((room - th) % 2 ? th + 1 : th) + 'px';
      }
    });
    // rows of one list whose words run over the same number of lines are one height (a long sentence in one must not make it taller than its neighbours)
    Array.prototype.forEach.call(within.querySelectorAll('.list'), function (list) {
      var byLines = {};
      Array.prototype.forEach.call(list.querySelectorAll('.lr'), function (row) {
        if (!row.getBoundingClientRect().height) return;
        (byLines[mostLines(row)] = byLines[mostLines(row)] || []).push(row);
      });
      Object.keys(byLines).forEach(function (k) {
        var rows = byLines[k], tall = Math.max.apply(null, rows.map(function (r) { return r.getBoundingClientRect().height; }));
        rows.forEach(function (row) {
          if (row.getBoundingClientRect().height >= tall - 0.5) return;
          var tx = row.querySelector('.tx'), bw = parseFloat(getComputedStyle(row).borderTopWidth) || 0, inner = tall - bw;
          row.style.minHeight = tall + 'px';
          if (tx) {
            var th = Math.ceil(tx.getBoundingClientRect().height), room = inner - 2 * (parseFloat(getComputedStyle(row).paddingTop) || 0);
            tx.style.minHeight = ((room - th) % 2 ? th + 1 : th) + 'px';
          }
        });
      });
    });
  }
  // the most lines any one run of words in a row takes, counted the way the lint counts them (each text node on its own)
  function mostLines(row) {
    var rg = document.createRange(), walk = document.createTreeWalker(row, NodeFilter.SHOW_TEXT), most = 0;
    for (var n = walk.nextNode(); n; n = walk.nextNode()) {
      if (!n.textContent.trim()) continue;
      rg.selectNodeContents(n);
      var tops = {}, c = 0;
      Array.prototype.forEach.call(rg.getClientRects(), function (q) { if (q.width > 0 && !tops[Math.round(q.top)]) { tops[Math.round(q.top)] = 1; c++; } });
      most = Math.max(most, c);
    }
    return most;
  }
  window.addEventListener('resize', wholeTitles);
  window.addEventListener('load', wholeTitles);
  wholeTitles();
  document.addEventListener('toggle', wholeTitles, true);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(wholeTitles);
  if (location.hash === '#lint') Array.prototype.forEach.call(document.querySelectorAll('details'), function (d) { d.open = true; });
  // iOS / Desktop right under the heading of the whole screen, then the picker of that platform's states (states with no platform show under both)
  var PLAT = { ios: 'iOS', desktop: 'Desktop' }, plats = [];
  data.states.forEach(function (st) { if (st.platform && plats.indexOf(st.platform) < 0) plats.push(st.platform); });
  var secs = data.states.map(function (st) { return document.getElementById('state-' + st.name); });
  var curPlat = plats[0] || '', curState = 0, lastOf = {};
  var platRow = h('div', 'segw'), platSeg = h('div', 'seg'), pickRow = h('div', 'segw'), pickSeg = h('div', 'seg'), subSeg = h('div', 'seg');
  platRow.id = 'platform'; pickRow.id = 'picker';
  function inPlat(i) { var p = data.states[i].platform; return !p || !plats.length || p === curPlat; }
  function showState(i) {
    curState = i; lastOf[curPlat] = i;
    secs.forEach(function (sc, j) { sc.hidden = j !== i; });
    // the two rows of toggles move into the screen that is showing
    var tog = secs[i].querySelector('.tog');
    tog.appendChild(pickRow);
    var g = data.states[i].group;
    Array.prototype.forEach.call(pickSeg.children, function (b) {
      var n = Number(b.getAttribute('data-state')), same = g && data.states[n].group === g;
      b.setAttribute('aria-pressed', String(n === i || !!same));
    });
    // a screen with several states ("Toolbar": closed, Sort open, ...) lists them in a second row
    subSeg.innerHTML = '';
    subSeg.hidden = !g;
    if (g) data.states.forEach(function (st, j) {
      if (!inPlat(j) || st.group !== g) return;
      var b = h('button', '', st.sub);
      b.type = 'button'; b.setAttribute('data-state', String(j)); b.setAttribute('aria-pressed', String(j === i));
      b.addEventListener('click', function () { showState(j); if (secs[j].__flash) secs[j].__flash(); });
      subSeg.appendChild(b);
    });
    wholeTitles();
  }
  function buildPicker() {
    pickSeg.innerHTML = '';
    var seen = {};
    data.states.forEach(function (st, i) {
      if (!inPlat(i)) return;
      if (st.group) { if (seen[st.group]) return; seen[st.group] = true; }
      var b = h('button', '', st.group || st.label);
      b.type = 'button'; b.setAttribute('data-state', String(i));
      b.addEventListener('click', function () { showState(i); if (secs[i].__flash) secs[i].__flash(); });
      pickSeg.appendChild(b);
    });
    // more than four fit no row of a phone: they wrap, two to a row, instead of squeezing into one and overlapping
    pickSeg.className = pickSeg.children.length > 4 ? 'seg many' : 'seg';
    pickRow.hidden = pickSeg.children.length < 2 && !data.states.some(function (st) { return st.group; });
  }
  function showPlatform(p) {
    curPlat = p;
    Array.prototype.forEach.call(platSeg.children, function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-plat') === p)); });
    buildPicker();
    var want = lastOf[p];
    if (want === undefined) for (var i = 0; i < data.states.length; i++) if (inPlat(i)) { want = i; break; }
    showState(want === undefined ? 0 : want);
  }
  // the lint opens each state in turn: the platform it is under, then the state itself
  window.__reviewShow = function (i) { if (data.states[i].platform) showPlatform(data.states[i].platform); showState(i); };
  if (plats.length > 1) {
    plats.forEach(function (p) {
      var b = h('button', '', PLAT[p] || p);
      b.type = 'button'; b.setAttribute('data-plat', p);
      b.addEventListener('click', function () { showPlatform(p); });
      platSeg.appendChild(b);
    });
    platRow.appendChild(platSeg);
    // by the title, at the right
    document.querySelector('.hrow').appendChild(platRow);
  }
  subSeg.hidden = true; subSeg.setAttribute('aria-label', 'States of this screen');
  pickRow.appendChild(pickSeg); pickRow.appendChild(subSeg);
  showPlatform(curPlat);
  // the pair for the whole page sits by Done, where the page ends
  var topKeys = allKeys.slice();
  var top = document.getElementById('top');
  if (topKeys.length) top.appendChild(pair(topKeys, 'the whole page', 'grp wide', 'differences'));
  paint();

  // ---- the artifact's db, and Done ----
  try {
    var db = await claude.use('db');
    if (db) {
      ref = db.doc('review/choices');
      ref.onSnapshot(function (s) {
        if (!s.exists) return;
        var d = s.data() || {};
        choice = Object.assign({}, d.choices || {});
        picked = Object.assign({}, d.picked || {});
        paint(); refreshPicks();
        if (d.done) msg.textContent = 'Sent. The agent is fixing and writing the reasons.';
      }, function () {});
    }
  } catch (e) {}
  document.getElementById('reset').addEventListener('click', function () {
    choice = {};
    msg.textContent = '';
    paint(); save();
  });
  // Done is always there to press: findings with no decision yet are asked about in the page, and stay open
  function send() {
    var undecided = allKeys.filter(function (k) { return !choice[k]; });
    var marks = Object.assign({}, choice);
    undecided.forEach(function (k) { marks[k] = 'undecided'; });
    return (async function () {
      done.disabled = true;
      var fix = allKeys.filter(function (k) { return choice[k] === 'fix'; }), keep = allKeys.filter(function (k) { return choice[k] === 'skip'; });
      var text = 'Done. Match the mock: ' + (fix.join(', ') || 'none') + '. Accept the build: ' + (keep.join(', ') || 'none') + '. Undecided (still open): ' + (undecided.join(', ') || 'none') + '. Picked colours: ' + (Object.keys(picked).map(function (k) { return k + '=' + picked[k]; }).join(', ') || 'none') + '. Please fix the first and write the reasons for the second.';
      if (ref) { try { await ref.set({ choices: marks, picked: picked, undecided: undecided, done: true }); } catch (e) {} }
      try {
        var c = await claude.use('comments');
        if (c) { await c.sendToClaude({ anchor: { path: '#done', x: 0, y: 0 }, text: text }); msg.textContent = 'Sent. The agent is fixing and writing the reasons.'; done.disabled = false; return; }
      } catch (e) {}
      msg.textContent = 'Saved. Tell the thread you are done.';
      done.disabled = false;
    })();
  }
  done.addEventListener('click', function () {
    var old = document.getElementById('ask');
    if (old) old.remove();
    var n = allKeys.filter(function (k) { return !choice[k]; }).length;
    if (!n) { send(); return; }
    var box = h('div', 'ask inl'), say = h('p', '', n + (n === 1 ? ' finding has' : ' findings have') + ' no decision yet. Rebuild anyway? ' + (n === 1 ? 'It stays' : 'They stay') + ' open.');
    box.id = 'ask';
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', 'Rebuild with undecided findings');
    var yes = h('button', 'btn done', 'Rebuild anyway'), no = h('button', 'btn sec', 'Keep reviewing');
    yes.type = 'button'; no.type = 'button';
    yes.addEventListener('click', function () { box.remove(); send(); });
    no.addEventListener('click', function () { box.remove(); });
    var row = h('div', 'askrow'); row.appendChild(no); row.appendChild(yes);
    box.appendChild(say); box.appendChild(row);
    // above the Done row, in the page's flow, so it never covers Done or the snapshot note
    var bar = document.querySelector('.donebar');
    bar.parentNode.insertBefore(box, bar);
  });
  // the snapshot time, in the viewer's own clock
  Array.prototype.forEach.call(document.querySelectorAll('time[datetime]'), function (t) {
    var d = new Date(t.getAttribute('datetime'));
    if (!isNaN(d.getTime())) t.textContent = d.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
  });
})();
`;
