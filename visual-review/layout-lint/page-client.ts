// The review page's script, as text (ci#250), written from what the owner asked for over the
// review pages so far: pins numbered like the list (a check that they match), an eye on each row
// that scrolls to the pictures, shows the row's text in a card and pulses that pin twice before
// it fades, a wrench (fix) and an X (not fixing) on each row where the X moves the row to a
// "Not fixing" group at the bottom, and Done, which tells the agent. Choices are kept in the
// artifact's db (`review/choices`) so a reload keeps them. The page works without the db and
// without comments: Done then says to tell the thread.

export const CLIENT = String.raw`
(async function () {
  var data = JSON.parse(document.getElementById('data').textContent);
  var state = {};
  var done = document.getElementById('done'), msg = document.getElementById('donemsg');
  var picks = [].slice.call(document.querySelectorAll('.pick'));
  var keys = picks.map(function (p) { return p.getAttribute('data-row'); });

  function rowOf(k) { return document.querySelector('.pick[data-row="' + k + '"]').closest('.row'); }
  function regroup() {
    keys.forEach(function (k) {
      var r = rowOf(k), card = r.closest('.state'), main = card.querySelector('.rows'), nf = card.querySelector('.nf');
      var to = state[k] === 'skip' ? nf : main;
      if (r.parentNode === to) return;
      var i = +r.getAttribute('data-i'), ref = null;
      [].some.call(to.querySelectorAll('.row'), function (x) { if (+x.getAttribute('data-i') > i) { ref = x; return true; } });
      to.insertBefore(r, ref);
    });
    [].forEach.call(document.querySelectorAll('.nf'), function (nf) { nf.hidden = !nf.querySelector('.row'); });
  }
  function paint() {
    regroup();
    keys.forEach(function (k) {
      [].forEach.call(document.querySelectorAll('input[name="' + k + '"]'), function (i) { i.checked = state[k] === i.value; });
    });
    done.disabled = !keys.every(function (k) { return state[k]; });
  }
  [].forEach.call(document.querySelectorAll('.row'), function (r, i) { r.setAttribute('data-i', i); });
  [].forEach.call(document.querySelectorAll('.pick input'), function (i) {
    i.addEventListener('change', function () { state[i.name] = i.value; paint(); save(); snap(); });
  });
  var ref = null;
  function save() { if (ref) ref.set({ choices: state, done: false }).catch(function () {}); }
  try {
    var db = await claude.use('db');
    if (db) {
      ref = db.doc('review/choices');
      ref.onSnapshot(function (s) {
        if (!s.exists) return;
        var d = s.data() || {};
        state = Object.assign({}, d.choices || {});
        paint();
        if (d.done) msg.textContent = 'Sent. The agent is fixing and writing the reasons.';
      }, function () {});
    }
  } catch (e) {}
  done.addEventListener('click', async function () {
    done.disabled = true;
    var fix = [], skip = [];
    data.states.forEach(function (st) {
      st.rows.forEach(function (r) {
        if (r.mark === 'matched' || r.mark === 'note') return;
        var k = st.name + '.' + r.n;
        (state[k] === 'skip' ? skip : fix).push(k);
      });
    });
    var text = 'Done. Fix: ' + (fix.join(', ') || 'none') + '. Not fixing: ' + (skip.join(', ') || 'none') + '. Please fix the first and write the reasons for the second.';
    if (ref) { try { await ref.set({ choices: state, done: true }); } catch (e) {} }
    try {
      var c = await claude.use('comments');
      if (c) { await c.sendToClaude({ anchor: { path: '#done', x: 0, y: 0 }, text: text }); msg.textContent = 'Sent. The agent is fixing and writing the reasons.'; return; }
    } catch (e) {}
    msg.textContent = 'Saved. Tell the thread you are done.';
  });

  // pins: one for each row on each picture, numbered like the list
  var ok = true;
  data.states.forEach(function (st) {
    ['mock', 'build'].forEach(function (side) {
      var sh = document.querySelector('.shot[data-state="' + st.name + '"][data-side="' + side + '"]');
      if (!sh) return;
      var W = +sh.getAttribute('data-w'), have = 0;
      st.rows.forEach(function (r) {
        var b = r[side + 'At'];
        if (!b) return;
        var ring = document.createElement('span'); ring.className = 'ring'; ring.setAttribute('data-n', r.n);
        ring.setAttribute('data-b', [b.x, b.y, b.w, b.h].join(','));
        var pin = document.createElement('span'); pin.className = 'pin'; pin.textContent = r.n; pin.setAttribute('data-n', r.n);
        pin.setAttribute('data-b', [b.x, b.y, b.w, b.h].join(','));
        sh.appendChild(ring); sh.appendChild(pin); have++;
      });
      if (st.rows.some(function (r) { return r.mark !== 'matched' && r[side + 'At']; }) && have === 0) ok = false;
    });
  });
  function place() {
    [].forEach.call(document.querySelectorAll('.shot'), function (sh) {
      var k = sh.clientWidth / +sh.getAttribute('data-w');
      // whole-pixel height, so what is below sits on whole pixels and centring reads true
      sh.style.aspectRatio = 'auto';
      sh.style.height = Math.round(sh.clientWidth * +sh.getAttribute('data-h') / +sh.getAttribute('data-w')) + 'px';
      [].forEach.call(sh.querySelectorAll('.ring,.pin'), function (e) {
        var b = e.getAttribute('data-b').split(',').map(Number);
        if (e.className.indexOf('ring') >= 0) {
          e.style.left = Math.round(b[0] * k) + 'px'; e.style.top = Math.round(b[1] * k) + 'px';
          e.style.width = Math.round(b[2] * k) + 'px'; e.style.height = Math.round(b[3] * k) + 'px';
        } else {
          e.style.left = Math.round(Math.min(b[0] + b[2], +sh.getAttribute('data-w') - 8) * k - 8) + 'px';
          e.style.top = Math.round(Math.max(b[1], 8) * k - 8) + 'px';
        }
      });
    });
  }
  place();
  if (window.ResizeObserver) { var ro = new ResizeObserver(place); [].forEach.call(document.querySelectorAll('.shot'), function (x) { ro.observe(x); }); }
  // every row to fix has a marker on a picture of its own state
  data.states.forEach(function (st) {
    var card = document.getElementById('state-' + st.name);
    st.rows.forEach(function (r) { if (r.mark !== 'matched' && !card.querySelector('.pin[data-n="' + r.n + '"]')) ok = false; });
  });
  var pc = document.getElementById('pincheck');
  if (pc) pc.textContent = ok ? '' : 'A row has no marker on a picture.';

  // the eye: scroll to the pictures, show the row's text beside them, pulse the marker twice
  var EYE = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';
  picks.forEach(function (p) {
    var k = p.getAttribute('data-row'), n = k.split('.')[1];
    var b = document.createElement('button');
    b.type = 'button'; b.className = 'eye'; b.setAttribute('aria-label', 'Show me item ' + n); b.innerHTML = EYE;
    b.addEventListener('click', function () {
      var card = p.closest('.state'), co = card.querySelector('.callout'), row = p.closest('.row');
      [].forEach.call(document.querySelectorAll('.pin.on,.ring.on'), function (x) { x.classList.remove('on'); });
      co.textContent = '';
      var t = document.createElement('b'); t.textContent = row.querySelector('.t').textContent;
      var d = document.createElement('span'); d.textContent = row.querySelector('.d').textContent;
      co.appendChild(t); co.appendChild(d); co.classList.add('on');
      card.querySelector('.grid').scrollIntoView({ behavior: 'smooth', block: 'start' });
      [].forEach.call(card.querySelectorAll('.pin[data-n="' + n + '"],.ring[data-n="' + n + '"]'), function (x) {
        x.classList.add('on');
        x.addEventListener('animationend', function (ev) { if (ev.animationName === 'fade') x.classList.remove('on'); });
      });
    });
    p.insertBefore(b, p.firstChild);
  });
  [].forEach.call(document.querySelectorAll('.callout'), function (c) { c.addEventListener('click', function () { c.classList.remove('on'); }); });

  // rows sit at whole-pixel heights, so an icon centred in a row is centred to the pixel
  function snap() {
    [].forEach.call(document.querySelectorAll('.row'), function (r) {
      var tx = r.children[1];
      tx.style.paddingBottom = '';
      if (Math.round(r.getBoundingClientRect().height) % 2) tx.style.paddingBottom = '1px';
    });
  }
  snap();
  window.addEventListener('resize', snap);
  if (window.ResizeObserver) new ResizeObserver(snap).observe(document.body);
  paint();
})();
`;
