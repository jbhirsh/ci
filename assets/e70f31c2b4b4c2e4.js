
      // job-summary's report page (jbhirsh/ci, job-summary/report.html): one
      // job's run beside its recent runs. Its data is the value report.ts
      // writes in place of the marker below (model.ts); everything here
      // only draws it, escaping every piece of text it writes as HTML.
      const data = await (async (packed) => {
  const bytes = Uint8Array.from(atob(packed), (c) => c.charCodeAt(0));
  const unzipped = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  const model = await new Response(unzipped).json();
  const columns = model.tests;
  if (columns && !Array.isArray(columns))
    model.tests = columns.title.map((_, i) => Object.fromEntries(Object.keys(columns).map((k) => [k, columns[k][i]])));
  return model;
})(document.getElementById('data').textContent);
      const N = data.runs.length;

      const fmt = (s) =>
        s == null
          ? '–'
          : s === 0
            ? '0s'
            : s < 1
              ? `${Math.max(1, Math.round(s * 1000))}ms`
              : s < 10
                ? `${Math.round(s * 10) / 10}s`
                : s < 60
                  ? `${Math.round(s)}s`
                  : s < 3600
                    ? `${Math.floor(s / 60)}m ${String(Math.round(s % 60)).padStart(2, '0')}s`
                    : `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`;
      const tick = (s) => (s === 0 ? '0' : s >= 60 && s % 60 === 0 ? `${s / 60}m` : fmt(s));
      const pct = (a, b) => (b > 0 ? `+${Math.round((a / b - 1) * 100)}%` : `+${fmt(a - b)}`);
      const ago = (iso) => {
        const ms = Date.now() - Date.parse(iso);
        if (!Number.isFinite(ms)) return '';
        const m = Math.max(0, Math.round(ms / 60000));
        return m < 60 ? `${m}m ago` : m < 2880 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`;
      };
      const $ = (id) => document.getElementById(id);
      const esc = (s) =>
        String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
      const short = (sha) => String(sha).slice(0, 7);

      // A small highlighter for test code (JavaScript, TypeScript) and Maestro
      // flows (YAML): enough to tell strings, keywords, numbers and comments
      // apart, with nothing to load.
      const JS_RULES = [
        ['c', /\/\/.*|\/\*[\s\S]*?\*\/|^\s+at .*/y],
        ['e', /\b[A-Z]\w*Error\b|^Assertion is false/y],
        ['s', /`(?:\\.|[^`\\])*`|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"/y],
        [
          'k',
          /\b(?:const|let|var|await|async|function|return|if|else|for|of|in|new|import|from|export|true|false|null|undefined|typeof)\b/y,
        ],
        ['f', /\b(?:it|test|describe|expect|beforeEach|afterEach)\b(?=\s*\(|\.)/y],
        ['n', /\b\d+(?:\.\d+)?\b/y],
        ['', /[A-Za-z_$][\w$]*|\s+|./y],
      ];
      const YAML_RULES = [
        ['c', /#.*/y],
        ['s', /"(?:\\.|[^"\\])*"|'[^']*'/y],
        ['p', /[\w-]+(?=\s*:)/y],
        ['k', /\b(?:true|false|null)\b/y],
        ['n', /\b\d+(?:\.\d+)?\b/y],
        ['', /[A-Za-z_][\w.\/-]*|\s+|./y],
      ];
      function highlight(line, yaml) {
        const rules = yaml ? YAML_RULES : JS_RULES;
        let out = '',
          i = 0;
        while (i < line.length) {
          for (const [cls, re] of rules) {
            re.lastIndex = i;
            const m = re.exec(line);
            if (!m || !m[0]) continue;
            out += cls ? `<b class="${cls}">${esc(m[0])}</b>` : esc(m[0]);
            i += m[0].length;
            break;
          }
        }
        return out;
      }
      // A failure's message, a line at a time; a diff's lines (Vitest's
      // "- Expected" and "+ Received") are coloured whole.
      // Long messages show their first MESSAGE_LINES lines until opened.
      const MESSAGE_LINES = 8;
      const openMessages = new Set();
      function message(cls, key, text, yaml) {
        const lines = text.split('\n');
        const long = lines.length > MESSAGE_LINES + 2;
        const open = !long || openMessages.has(key);
        const shown = open ? text : lines.slice(0, MESSAGE_LINES).join('\n');
        const more = long
          ? `<button type="button" class="msgmore" data-msg="${esc(key)}">${open ? 'Show less' : `Show all ${lines.length} lines`}</button>`
          : '';
        return `<pre class="${cls} hl">${hlBlock(shown, yaml)}${more}</pre>`;
      }
      const hlBlock = (text, yaml) =>
        text
          .split('\n')
          .map((line) =>
            /^- /.test(line)
              ? `<b class="del">${esc(line)}</b>`
              : /^\+ /.test(line)
                ? `<b class="ins">${esc(line)}</b>`
                : /^\s*❯ /.test(line)
                  ? `<b class="c">${esc(line)}</b>`
                  : highlight(line, yaml),
          )
          .join('\n');
      // What the filter matched, marked in a name.
      function marked(text) {
        const q = state.q.trim();
        if (!q) return esc(text);
        const at = text.toLowerCase().indexOf(q.toLowerCase());
        return at < 0
          ? esc(text)
          : esc(text.slice(0, at)) +
              '<mark>' +
              esc(text.slice(at, at + q.length)) +
              '</mark>' +
              esc(text.slice(at + q.length));
      }

      // Tooltips: measured at the left edge, where nothing squeezes them, then put
      // right of the pointer, or left of it when they wouldn't fit there.
      const tip = $('tip');
      function showTip(e, html) {
        tip.innerHTML = html;
        tip.hidden = false;
        tip.style.left = '0px';
        tip.style.top = '0px';
        const w = tip.offsetWidth,
          h = tip.offsetHeight;
        const px = e.clientX ?? 0,
          py = e.clientY ?? 0;
        tip.style.left = (px + 14 + w <= innerWidth - 8 ? px + 14 : Math.max(8, px - 14 - w)) + 'px';
        tip.style.top = (py + 14 + h <= innerHeight - 8 ? py + 14 : Math.max(8, py - 14 - h)) + 'px';
      }
      function hideTip() {
        tip.hidden = true;
      }
      function bindTip(el, html) {
        el.addEventListener('mousemove', (e) => showTip(e, html()));
        el.addEventListener('mouseleave', hideTip);
        el.addEventListener('focus', () => {
          const b = el.getBoundingClientRect();
          showTip({ clientX: b.right, clientY: b.top }, html());
        });
        el.addEventListener('blur', hideTip);
      }

      const tests = data.tests ?? [];
      // A probe's measurements, each part's value in each start: the rows
      // Needs attention reads (null without job-summary's measurements input).
      const measures = data.measurements?.rows ?? [];
      const nouns = esc(data.noun) + 's';
      const Nouns = nouns[0].toUpperCase() + nouns.slice(1);
      const runName = (i) => (i === N ? 'This run' : `Run #${data.runs[i]?.number ?? '?'}`);
      const groups = {
        failed: tests.filter((t) => t.result === 'failed'),
        rerun: tests.filter((t) => t.result === 'passed on re-run'),
        slower: tests.filter((t) => t.slower),
        flaky: tests.filter((t) => t.flaky),
      };
      // The groups (folder, file, describe block) holding a failed test.
      const failedGroups = () =>
        groups.failed.flatMap((t) => [t.folder, t.folder + t.file, t.folder + t.file + ' › ' + t.block]);
      const state = {
        sort: { key: null, dir: 1 },
        filter: 'all',
        q: '',
        open: new Set(failedGroups()),
        code: new Set(tests.map((t, i) => (t.result === 'failed' && t.code ? i : -1)).filter((i) => i >= 0)),
      };

      // Redraws the charts at their card's new width (render sets it).
      let redrawCharts = () => {};
      // A chart's width: its card's, but never so narrow its labels crowd (a
      // phone scrolls it instead).
      const chartWidth = (id) => Math.max(560, $(id).clientWidth || 980);

      function render() {
        const steps = data.steps;
        const ran = tests.filter((t) => t.result !== 'skipped');
        const failedSteps = steps.filter((s) => s.conclusion === 'failure');
        document.title = `${data.job}${data.run ? ` · run #${data.run.number}` : ''}`;
        $('crumbs').innerHTML =
          `<a href="https://github.com/${esc(data.repo)}">${esc(data.repo)}</a> › ${esc(data.workflow)}${data.run ? ` › <a href="${esc(data.run.url)}">run #${data.run.number}</a> · ${esc(short(data.run.sha))} on ${esc(data.run.branch)}${Number.isFinite(Date.parse(data.run.when)) ? ` · ${esc(new Date(data.run.when).toLocaleString())}` : ''}` : ''}`;
        const verdict = groups.failed.length
          ? `<span class="pill bad">${groups.failed.length} of ${ran.length} ${nouns} failed</span>`
          : failedSteps.length
            ? `<span class="pill bad">${esc(failedSteps[0].name)} failed</span>`
            : data.tests
              ? `<span class="pill ok">${ran.length} ${nouns} passed</span>`
              : '<span class="pill ok">no step failed</span>';
        $('title').innerHTML = `${esc(data.job)} ${verdict}`;
        const facts = [`<span>Job time <b>${fmt(data.seconds)}</b></span>`];
        if (data.usual) {
          const vs = Math.round((data.seconds / data.usual - 1) * 100);
          facts.push(
            `<span>Usual <b>${fmt(data.usual)}</b> <span class="${vs >= 5 ? 'slow' : ''}">${vs >= 5 ? `${vs}% slower` : vs <= -5 ? `${-vs}% faster` : 'about the same'}</span></span>`,
          );
        } else facts.push('<span>No usual time yet: three earlier runs that passed make one</span>');
        facts.push(`<span>Steps <b>${steps.length}</b></span>`);
        if (data.tests) facts.push(`<span>${Nouns} <b>${tests.length}</b></span>`);
        if (N) facts.push(`<span>Compared with the last ${N} runs on this branch and the default branch</span>`);
        $('facts').innerHTML = facts.join('');
        $('problem-card').hidden = !data.problem;
        $('problem').textContent = data.problem;

        // Needs attention: each item goes to where the page shows it.
        const att = [];
        const goTest = (t) => `tabindex="0" role="link" data-go="test:${tests.indexOf(t)}"`;
        const goStep = (st) => `tabindex="0" role="link" data-go="step:${st.i}"`;
        const go = '<span class="go">Show ↓</span>';
        const where = (t) =>
          t.file ? `<span class="muted"> · ${esc(t.folder + t.file)}${t.block ? ` › ${esc(t.block)}` : ''}</span>` : '';
        groups.failed.forEach((t) =>
          att.push(
            `<li ${goTest(t)}><span class="tag bad">Failed</span><span>${esc(t.title)}${where(t)} after ${fmt(t.seconds)}${go}${t.message ? message('msg', `a${tests.indexOf(t)}`, t.message, /\.ya?ml$/.test(t.path)) : ''}</span></li>`,
          ),
        );
        if (!groups.failed.length)
          failedSteps.forEach((s) =>
            att.push(`<li ${goStep(s)}><span class="tag bad">Failed step</span><span>${esc(s.name)}${go}</span></li>`),
          );
        groups.rerun.forEach((t) =>
          att.push(
            `<li ${goTest(t)}><span class="tag warn">Re-run</span><span>${esc(t.title)}${where(t)} passed on a re-run${go}</span></li>`,
          ),
        );
        groups.flaky.forEach((t) => {
          const results = [...t.hist, t.result].filter((h) => h);
          const bad = results.filter((h) => h === 'failed' || h === 'passed on re-run').length;
          att.push(
            `<li ${goTest(t)}><span class="tag flaky">Flaky</span><span>${esc(t.title)}${where(t)}: failed ${bad} of its last ${results.length} runs${go}</span></li>`,
          );
        });
        [...steps.filter((s) => s.slower), ...groups.slower].forEach((x) =>
          att.push(
            `<li ${x.i ? goStep(x) : goTest(x)}><span class="tag warn">Slower</span><span>${esc(x.i ? x.name : x.title)}${x.i ? ' (step)' : where(x)}: ${fmt(x.seconds)}, usually ${fmt(x.usual)} (${pct(x.seconds, x.usual)})${go}</span></li>`,
          ),
        );
        // A measurement slower than usual: the same words as the summary's line.
        measures.forEach((m, k) => {
          if (m.slower)
            att.push(
              `<li tabindex="0" role="link" data-go="measure:${k}"><span class="tag warn">Slower</span><span>${esc(m.op)} › ${esc(m.label)}, ${m.start} (measurement): ${mms(m.ms)}, usually ${mms(m.usual)} (${m.usual > 0 ? pct(m.ms, m.usual) : `+${mms(m.ms - m.usual)}`})${go}</span></li>`,
            );
        });
        $('attention').innerHTML = att.join('');
        $('attention')
          .querySelectorAll('[data-go]')
          .forEach((li) => {
            const open = () => {
              const [kind, n] = li.dataset.go.split(':');
              kind === 'step' ? showStep(+n) : kind === 'measure' ? showMeasure(+n) : showTest(+n);
            };
            li.addEventListener('click', open);
            li.addEventListener('keydown', (e) => {
              // A key on a control inside the item (Show all lines) is its own.
              if (e.target !== li) return;
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                open();
              }
            });
          });
        $('attention-card').hidden = !att.length;

        $('measures-card').hidden = !data.measurements;
        if (data.measurements) drawMeasures();

        $('steps-card').hidden = !steps.length;
        if (steps.length) drawSteps(steps, data.seconds || steps.reduce((n, s) => Math.max(n, s.start + s.seconds), 0));
        $('tests-card').hidden = !data.tests;
        if (data.tests) drawTests();
        $('history-card').hidden = !N;
        if (N) drawHistory();
        const notes = data.notes ?? [];
        const load = data.load ?? [];
        $('notes-card').hidden = !notes.length && !load.length;
        $('notes').hidden = !notes.length;
        $('notes').innerHTML = notes.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('');
        $('load-wrap').hidden = !load.length;
        if (load.length) drawLoad(steps, load);
        redrawCharts = () => {
          if (N) drawHistory();
          if (load.length) drawLoad(steps, load);
        };
        $('foot').textContent = `Written by jbhirsh/ci's job-summary${data.run ? ` for run #${data.run.number}` : ''}.`;
      }

      const NS = 'http://www.w3.org/2000/svg';
      function svgEl(name, attrs, parent) {
        const el = document.createElementNS(NS, name);
        for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
        parent?.appendChild(el);
        return el;
      }
      function niceStep(total) {
        const raw = Math.max(total, 1) / 6;
        // Whole minutes once the ticks are over a minute apart, whole hours
        // past that: always about six ticks, however long the span.
        if (raw > 45)
          return [60, 120, 180, 300, 600, 900, 1800, 3600].find((s) => s >= raw) ?? Math.ceil(raw / 3600) * 3600;
        const p = 10 ** Math.floor(Math.log10(raw));
        return [1, 2, 5, 10].map((m) => m * p).find((s) => s >= raw);
      }

      // The job's time, run by run, with the usual time labelled where its line ends.
      function drawHistory() {
        const runs = [
          ...data.runs.map((r) => ({ ...r })),
          {
            ...(data.run ?? { number: 0, sha: '', branch: '', when: '' }),
            seconds: data.seconds,
            conclusion:
              groups.failed.length || data.steps.some((s) => s.conclusion === 'failure') ? 'failure' : 'success',
            self: true,
          },
        ];
        $('history-title').textContent = `Job time, last ${runs.length} runs`;
        const W = chartWidth('history'),
          H = 240,
          left = 66,
          bottom = 34,
          top = 30;
        const max = Math.max(...runs.map((r) => r.seconds), data.usual ?? 0) * 1.15 || 1;
        const svg = svgEl('svg', {
          width: W,
          height: H,
          viewBox: `0 0 ${W} ${H}`,
          role: 'img',
          'aria-label': 'Job time for the last runs',
        });
        const y = (s) => H - bottom - (s / max) * (H - bottom - top);
        const g = svgEl('g', { class: 'grid' }, svg),
          ax = svgEl('g', { class: 'axis' }, svg);
        const step = niceStep(max);
        for (let t = 0; t <= max; t += step) {
          svgEl('line', { x1: left, x2: W - 90, y1: y(t), y2: y(t) }, g);
          svgEl('text', { x: left - 8, y: y(t) + 4, 'text-anchor': 'end' }, ax).textContent = tick(t);
        }
        const bw = (W - left - 100) / runs.length;
        runs.forEach((r, i) => {
          const bx = left + i * bw + bw * 0.18;
          const link = r.self
            ? svg
            : svgEl(
                'a',
                {
                  href: r.url,
                  target: '_blank',
                  rel: 'noopener',
                  'aria-label': `Run #${r.number}`,
                },
                svg,
              );
          const bar = svgEl(
            'rect',
            {
              class: `bar ${r.self ? 'this' : ''} ${r.conclusion === 'failure' && !r.self ? 'bad' : ''}`,
              x: bx,
              y: y(r.seconds),
              width: bw * 0.64,
              height: Math.max(0, H - bottom - y(r.seconds)),
              rx: 3,
              tabindex: r.self ? 0 : -1,
            },
            link,
          );
          svgEl('text', { x: bx + bw * 0.32, y: H - 14, 'text-anchor': 'middle', class: 'axis' }, ax).textContent =
            r.self ? 'this' : `#${r.number}`;
          if (H - bottom - y(r.seconds) > 22)
            svgEl(
              'text',
              { x: bx + bw * 0.32, y: y(r.seconds) + 16, 'text-anchor': 'middle', class: 'inbar' },
              svg,
            ).textContent = fmt(r.seconds);
          // A keyboard reaches an earlier run's bar through its link.
          bindTip(
            r.self ? bar : link,
            () =>
              `<b>${r.self ? 'This run' : 'Run #' + r.number}</b> · ${r.conclusion === 'failure' ? 'failed' : r.conclusion === 'success' ? 'passed' : esc(r.conclusion || 'running')}<br><span class="k">Time</span> ${fmt(r.seconds)}${data.usual ? ` (usual ${fmt(data.usual)})` : ''}<br><span class="k">Commit</span> ${esc(short(r.sha))} on ${esc(r.branch)}<br><span class="k">When</span> ${r.self ? 'now' : esc(ago(r.when))}${r.self ? '' : '<br><span class="k">Click to open that run</span>'}`,
          );
        });
        if (data.usual) {
          svgEl('line', { class: 'usual', x1: left, x2: W - 90, y1: y(data.usual), y2: y(data.usual) }, svg);
          const label = svgEl('text', { x: W - 84, y: y(data.usual) - 2, class: 'axis', tabindex: 0 }, svg);
          svgEl('tspan', { x: W - 84 }, label).textContent = 'usual';
          svgEl('tspan', { x: W - 84, dy: 14 }, label).textContent = fmt(data.usual);
          bindTip(label, () => `<b>Usual: ${fmt(data.usual)}</b><br>The middle time of the earlier runs that passed`);
        }
        $('history').replaceChildren(svg);
      }

      // CPU across the job, on the same time axis as the steps, so a slow step can
      // be read against what the machine was doing then.
      function drawLoad(steps, samples) {
        const total = Math.max(
          data.seconds,
          ...steps.map((st) => st.start + st.seconds),
          ...samples.map((p) => p.t),
          1,
        );
        const W = chartWidth('load'),
          H = 206,
          left = 50,
          right = 46,
          top = 30,
          bottom = 26;
        const x = (t) => left + (t / total) * (W - left - right);
        const yi = (v) => H - bottom - (v / 100) * (H - bottom - top);
        const svg = svgEl('svg', {
          width: W,
          height: H,
          viewBox: `0 0 ${W} ${H}`,
          role: 'img',
          'aria-label': 'CPU over the job',
        });
        // Steps that ran at the same time (a `parallel:` block) share one band
        // and one badge: theirs would otherwise sit on top of each other. A band
        // too narrow to read is left out, with its steps.
        const spans = [];
        [...steps]
          .sort((a, c) => a.start - c.start)
          .forEach((st) => {
            const last = spans.at(-1);
            if (last && st.start < last.end) {
              last.steps.push(st);
              last.end = Math.max(last.end, st.start + st.seconds);
            } else spans.push({ start: st.start, end: st.start + st.seconds, steps: [st] });
          });
        const bands = spans.filter((band) => (band.end - band.start) / total > 0.04);
        const keyed = bands.flatMap((band) => band.steps).sort((a, c) => a.i - c.i);
        // A badge starts after the one before it, so a wide one is never covered.
        let taken = 0;
        bands.forEach((band, k) => {
          svgEl(
            'rect',
            {
              class: 'band',
              x: x(band.start),
              y: top,
              width: x(band.end) - x(band.start),
              height: H - top - bottom,
              opacity: k % 2 ? 0.45 : 0.9,
            },
            svg,
          );
          // A numbered badge over the band; the names are in the key under the chart.
          const numbers = band.steps.map((st) => st.i).sort((a, c) => a - c);
          const first = band.steps.find((st) => st.i === numbers[0]);
          const badge = svgEl(
            'g',
            {
              class: 'badge',
              tabindex: 0,
              role: 'link',
              'aria-label': band.steps.map((st) => `Step ${st.i}: ${st.name}`).join(', '),
            },
            svg,
          );
          const label = numbers.length === 1 ? `${numbers[0]}` : `${numbers[0]}–${numbers.at(-1)}`;
          const width = numbers.length === 1 ? 18 : label.length * 7 + 10;
          const cx = Math.max(x(band.start) + 12, taken + 11);
          taken = cx - 9 + width;
          if (numbers.length === 1) svgEl('circle', { cx, cy: top - 12, r: 9 }, badge);
          else svgEl('rect', { x: cx - 9, y: top - 21, width, height: 18, rx: 9 }, badge);
          svgEl('text', { x: cx - 9 + width / 2, y: top - 8, 'text-anchor': 'middle' }, badge).textContent = label;
          bindTip(
            badge,
            () =>
              band.steps
                .map(
                  (st) =>
                    `<b>${st.i}. ${esc(st.name)}</b><br><span class="k">Ran</span> ${fmt(st.start)} → ${fmt(st.start + st.seconds)} into the job<br><span class="k">Took</span> ${fmt(st.seconds)}${st.usual ? ` (usual ${fmt(st.usual)})` : ''}<br>`,
                )
                .join('') + '<span class="k">Click to see it in Steps</span>',
          );
          badge.addEventListener('click', () => showStep(first.i));
          badge.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') showStep(first.i);
          });
        });
        $('stepkey').innerHTML = keyed
          .map((st) => `<button type="button" data-step="${st.i}"><b>${st.i}</b> ${esc(st.name)}</button>`)
          .join('');
        $('stepkey')
          .querySelectorAll('button')
          .forEach((b) => b.addEventListener('click', () => showStep(+b.dataset.step)));
        const g = svgEl('g', { class: 'grid' }, svg),
          ax = svgEl('g', { class: 'axis' }, svg);
        for (let v = 0; v <= 100; v += 25) {
          svgEl('line', { x1: left, x2: W - right, y1: yi(v), y2: yi(v) }, g);
          svgEl('text', { x: left - 6, y: yi(v) + 4, 'text-anchor': 'end' }, ax).textContent = `${v}%`;
        }
        const step = niceStep(total);
        for (let t = 0; t <= total; t += step)
          svgEl('text', { x: x(t), y: H - 8, 'text-anchor': 'middle' }, ax).textContent = tick(t);
        svgEl('polyline', { class: 'loadline', points: samples.map((p) => `${x(p.t)},${yi(p.busy)}`).join(' ') }, svg);
        $('settle-key').hidden = data.settle == null;
        if (data.settle != null) {
          svgEl('line', { class: 'usual', x1: left, x2: W - right, y1: yi(data.settle), y2: yi(data.settle) }, svg);
          svgEl(
            'text',
            {
              x: W - right - 4,
              y: yi(data.settle) - 5,
              'text-anchor': 'end',
              class: 'peaklabel muted-label',
            },
            svg,
          ).textContent = `settle wait's limit, ${data.settle}% busy`;
        }
        // The peak, on the line, labelled on whichever side has room.
        const peak = samples.reduce((a, c) => (c.busy > a.busy ? c : a));
        svgEl(
          'circle',
          {
            cx: x(peak.t),
            cy: yi(peak.busy),
            r: 4,
            fill: 'var(--bad)',
            stroke: 'var(--surface)',
            'stroke-width': 2,
          },
          svg,
        );
        const peakText = `peak ${Math.round(peak.busy)}% at ${fmt(peak.t)}`;
        const onLeft = x(peak.t) - 8 - peakText.length * 6.2 > left + 4;
        svgEl(
          'text',
          {
            x: x(peak.t) + (onLeft ? -8 : 8),
            y: yi(peak.busy) + (onLeft ? 4 : 16),
            'text-anchor': onLeft ? 'end' : 'start',
            class: 'peaklabel',
          },
          svg,
        ).textContent = peakText;
        const cursor = svgEl(
          'line',
          { class: 'cursor', x1: 0, x2: 0, y1: top, y2: H - bottom, visibility: 'hidden' },
          svg,
        );
        const hit = svgEl(
          'rect',
          {
            x: left,
            y: top,
            width: W - left - right,
            height: H - top - bottom,
            fill: 'transparent',
          },
          svg,
        );
        hit.addEventListener('mousemove', (e) => {
          const b = svg.getBoundingClientRect();
          const t = (((e.clientX - b.left) * (W / b.width) - left) / (W - left - right)) * total;
          const p = samples.reduce((a, c) => (Math.abs(c.t - t) < Math.abs(a.t - t) ? c : a));
          const running = steps.filter((q) => p.t >= q.start && p.t < q.start + q.seconds);
          cursor.setAttribute('x1', x(p.t));
          cursor.setAttribute('x2', x(p.t));
          cursor.setAttribute('visibility', 'visible');
          showTip(
            e,
            `<b>${fmt(p.t)} into the job</b><br><span class="k">CPU busy</span> ${Math.round(p.busy)}%<br><span class="k">Load average</span> ${p.load} (1 minute)${running.map((st) => `<br><span class="k">Step</span> ${st.i}. ${esc(st.name)}`).join('')}`,
          );
        });
        hit.addEventListener('mouseleave', () => {
          cursor.setAttribute('visibility', 'hidden');
          hideTip();
        });
        $('load').replaceChildren(svg);
      }

      // The steps: a row each, with its bar where it ran in the job, its times
      // and its recent runs.
      function drawSteps(steps, total) {
        const step = niceStep(total);
        const ticks = [];
        for (let t = 0; t <= total; t += step) ticks.push(t);
        const at = (t) => (t / total) * 100;
        const axis = `<div class="axisrow">${ticks.map((t) => `<span style="left:${at(t)}%">${tick(t)}</span>`).join('')}</div>`;
        const cols = [
          ['#', 'i', 'num'],
          ['Step', 'name', ''],
          [axis, null, 'tl'],
          ['This run', 'seconds', 'num'],
          ['Usual', 'usual', 'num'],
          ['Change', 'change', 'num'],
          ['Last runs', null, ''],
        ];
        const rows = steps.map((s) => ({
          ...s,
          change: s.usual ? s.seconds / s.usual - 1 : -Infinity,
        }));
        const { key, dir } = state.sort;
        if (key) rows.sort((a, b) => (a[key] > b[key] ? 1 : a[key] < b[key] ? -1 : 0) * dir);
        const grid = ticks.map((t) => `<i class="tick" style="left:${at(t)}%"></i>`).join('');
        const t = $('steps');
        // A sortable column's header is a button, for the keyboard and screen
        // readers too; the column sorted says which way.
        const head = ([h, k, c]) =>
          k
            ? `<th class="${c}" aria-sort="${k === key ? (dir > 0 ? 'ascending' : 'descending') : 'none'}"><button type="button" class="sortbtn" data-k="${k}">${h}</button></th>`
            : `<th class="${c}">${h}</th>`;
        t.innerHTML = `<thead><tr>${cols.map(head).join('')}</tr></thead><tbody>${rows
          .map((s) => {
            const cls = s.conclusion === 'failure' ? 'bad' : s.slower ? 'slow' : '';
            const was =
              s.slower && s.usual ? `<i class="was" style="left:${at(s.start)}%;width:${at(s.usual)}%"></i>` : '';
            const change = s.usual
              ? `${Math.round(s.change * 100) >= 0 ? '+' : ''}${Math.round(s.change * 100)}%`
              : '–';
            return `<tr id="step-${s.i}"><td class="num muted">${s.i}</td><td><span class="stepname" title="${esc(s.name)}">${s.conclusion === 'failure' ? '<span class="res bad">✖</span> ' : ''}${esc(s.name)}</span></td><td class="tl"><div class="track">${grid}<i class="seg ${cls}" tabindex="0" data-step="${s.i - 1}" style="left:${at(s.start)}%;width:max(3px, ${at(s.seconds)}%)"></i>${was}</div></td><td class="num ${s.slower ? 'slowtxt' : ''}">${fmt(s.seconds)}</td><td class="num muted">${s.usual == null ? 'n/a' : fmt(s.usual)}</td><td class="num ${s.slower ? 'slowtxt' : 'muted'}">${change}</td><td>${spark(s)}</td></tr>`;
          })
          .join('')}</tbody>`;
        t.querySelectorAll('.sortbtn').forEach((b) =>
          b.addEventListener('click', () => {
            const k = b.dataset.k;
            state.sort = { key: k, dir: state.sort.key === k ? -state.sort.dir : 1 };
            drawSteps(steps, total);
            t.querySelector(`.sortbtn[data-k="${k}"]`)?.focus();
          }),
        );
        t.querySelectorAll('.seg').forEach((el) => {
          const s = steps[+el.dataset.step];
          bindTip(
            el,
            () =>
              `<b>${esc(s.name)}</b><br><span class="k">Ran</span> ${fmt(s.start)} → ${fmt(s.start + s.seconds)} into the job<br><span class="k">This run</span> ${fmt(s.seconds)}${s.conclusion === 'failure' ? ' · failed' : ''}<br><span class="k">Usual</span> ${s.usual == null ? 'not enough earlier runs' : fmt(s.usual) + (s.slower ? ` (${pct(s.seconds, s.usual)})` : '')}`,
          );
        });
        t.querySelectorAll('[data-spark]').forEach((el) => {
          const s = steps[+el.dataset.spark];
          el.querySelectorAll('.b').forEach((bar) =>
            bindTip(bar, () => {
              const i = +bar.dataset.i;
              const v = i === N ? s.seconds : s.past[i];
              return `<b>${runName(i)}</b><br><span class="k">${esc(s.name)}</span><br><span class="k">Time</span> ${fmt(v)}${s.usual ? ` (usual ${fmt(s.usual)})` : ''}${i === N ? '' : '<br><span class="k">Click to open that run</span>'}`;
            }),
          );
        });
      }
      // Where the time went (data.measurements, null without job-summary's
      // measurements input, and the card hidden then): a request's parts,
      // each with a warm and a cold value, or none: its ms, its start (ms
      // from the browser sending the request), its runs on main (lined up
      // with data.measurements.runs, not data.runs: their history is main's
      // runs of one event of this workflow), their median and whether it's
      // slower. Parts are in time order: the browser's whole request at
      // depth 0; loading the code and the server at 1; inside the server,
      // its other phases and the GraphQL fields by their path. Three levels:
      // a lane per request; a waterfall when one is opened, whose server bar
      // fans out into a waterfall of its own; and a row's details when one
      // is picked. Its names start with m, apart from the page's own.
      const MKIND = {
        browser: 'k-net',
        cold: 'k-cold',
        server: 'k-server',
        phase: 'k-server',
        field: 'k-field',
      };
      const MABOUT = {
        browser:
          'From the browser sending the request to the last byte of its answer (Resource Timing). Most of what isn’t the server is the network and Vercel’s routing.',
        loaded:
          'Loading the function’s code, before the handler first ran. Only a cold start has it, and nothing in the server’s own time can make it shorter.',
        total: 'The handler’s own time, from the request reaching it until its answer’s headers went out.',
        deps: 'Building the API’s services, once per instance.',
        'db-open': 'Opening and checking the database, once per instance, inside the first field that reads it.',
      };
      // Warm, unless no request ran warm.
      let mmode = (data.measurements?.ops ?? []).some((op) => op.nodes.some((n) => n.warm)) ? 'warm' : 'cold';
      const mopen = new Set();
      let msel = null;
      const mkey = (op, n) => JSON.stringify([op.name, n.key]);
      const mms = (v) =>
        v == null
          ? '–'
          : v === 0
            ? '0ms'
            : v < 1
              ? `${v.toFixed(1)}ms`
              : v < 10
                ? `${Math.round(v * 10) / 10}ms`
                : v < 1000
                  ? `${Math.round(v)}ms`
                  : fmt(v / 1000);
      const mbig = (v) => {
        const [, n, u] = mms(v).match(/^([\d.]+)(\D*)$/) ?? [, mms(v), ''];
        return `${esc(n)}<span class="u">${esc(u)}</span>`;
      };
      function mchange(v) {
        if (!v || v.usual == null) return { cls: '', text: 'no usual yet' };
        // A part that took no time on main has no ratio: say how much more.
        if (v.usual === 0)
          return v.ms === 0 ? { cls: '', text: '≈ usual' } : { cls: v.slower ? 'slow' : '', text: `+${mms(v.ms)}` };
        const r = v.ms / v.usual;
        if (v.slower)
          return {
            cls: 'slow',
            text: r >= 2 ? `${r.toFixed(1)}× usual` : `+${Math.round((r - 1) * 100)}%`,
          };
        if (Math.abs(r - 1) < 0.1) return { cls: '', text: '≈ usual' };
        return {
          cls: r < 1 ? 'fast' : '',
          text: `${r < 1 ? '−' : '+'}${Math.abs(Math.round((r - 1) * 100))}%`,
        };
      }
      const mat = (n) => n[mmode];
      // How long a bar is drawn: a repeated field's span, its calls from the
      // first's start to the last's end, where ms adds them up.
      const mlen = (v) => v.span ?? v.ms;
      // A bar's place on an axis from `from` to `to`, in percent, kept on it.
      const mplace = (v, from, to) => {
        const left = Math.min(100, Math.max(0, ((v.start - from) / (to - from || 1)) * 100));
        const width = Math.min(100 - left, (mlen(v) / (to - from || 1)) * 100);
        return `left:${left.toFixed(2)}%;width:${width.toFixed(2)}%`;
      };
      const mkind = (n, v) => (v?.slower ? 'seg-slow' : MKIND[n.kind]);
      function mspark(v) {
        const W = 104,
          H = 30;
        const all = [...(v?.past ?? []), v?.ms ?? null];
        const got = all.filter((x) => x != null);
        if (got.length < 2) return '';
        const top = Math.max(...got, v.usual ?? 0) * 1.1 || 1;
        const x = (i) => (i / (all.length - 1)) * W;
        const y = (val) => H - (val / top) * H;
        const pts = all
          .map((val, i) => (val == null ? null : `${x(i).toFixed(1)},${y(val).toFixed(1)}`))
          .filter(Boolean);
        const u =
          v.usual == null
            ? ''
            : `<line x1="0" x2="${W}" y1="${y(v.usual)}" y2="${y(v.usual)}" stroke="var(--muted)" stroke-dasharray="2 3" stroke-width="1"/>`;
        const c = v.slower ? 'var(--k-slow)' : 'var(--accent)';
        return `<svg width="${W}" height="${H}" aria-hidden="true">${u}<polyline points="${pts.join(' ')}" fill="none" stroke="var(--bar)" stroke-width="1.5" stroke-linejoin="round"/>${all
          .map((val, i) =>
            val == null || i === all.length - 1
              ? ''
              : `<circle cx="${x(i)}" cy="${y(val)}" r="1.6" fill="var(--bar)"/>`,
          )
          .join(
            '',
          )}<circle cx="${W}" cy="${y(v.ms)}" r="3.5" fill="${c}" stroke="var(--surface)" stroke-width="1.5"/></svg>`;
      }
      // One line on what the request was made of: its biggest part.
      // A lane's root in this start: the browser's time, else the
      // server's, else its first part that has a value; none when no part
      // has one.
      const mroot = (op) =>
        op.nodes.find((n) => n.key === 'browser' && mat(n)) ??
        op.nodes.find((n) => n.key === 'total' && mat(n)) ??
        op.nodes.find((n) => mat(n));
      // A lane's own value: its root's, but with no browser time and a
      // server, loading the code and the server together, as they ran one
      // after the other in a fresh process (probe/node): this run's, its
      // runs on main (where both were kept), their median once there are
      // 3, and slower when either part is.
      function mlane(op, root) {
        const v = mat(root);
        const loaded = op.nodes.find((n) => n.key === 'loaded' && mat(n));
        if (root.key !== 'total' || !loaded) return v;
        const l = mat(loaded);
        const past = v.past.map((p, i) => (p == null || l.past[i] == null ? null : p + l.past[i]));
        const got = past.filter((p) => p != null).sort((a, b) => a - b);
        const mid = Math.floor(got.length / 2);
        const usual = got.length < 3 ? null : got.length % 2 ? got[mid] : (got[mid - 1] + got[mid]) / 2;
        return { ...v, ms: v.ms + l.ms, past, usual, slower: v.slower || l.slower };
      }
      // The span a lane's bars are drawn on: its browser's time, or, without
      // one, from its first part's start to its last one's end.
      function mspan(op, root) {
        const vs = root.key === 'browser' ? [mat(root)] : op.nodes.map(mat).filter(Boolean);
        return [Math.min(...vs.map((v) => v.start)), Math.max(...vs.map((v) => v.start + mlen(v)))];
      }
      function mwhy(op, root) {
        const browser = root.key === 'browser';
        const loaded = op.nodes.find((n) => n.key === 'loaded' && mat(n));
        const server = op.nodes.find((n) => n.kind === 'server' && mat(n));
        const s = server ? mat(server).ms : 0,
          l = loaded ? mat(loaded).ms : 0;
        if (!browser && !s && !l) return esc(root.title);
        // Without the browser's time there's no network share to tell.
        const B = browser ? mat(root).ms : l + s;
        const parts = [
          ...(browser ? [['network & Vercel', Math.max(0, B - s - l)]] : []),
          ['starting up', l],
          ['the server', s],
        ].sort((a, b) => b[1] - a[1]);
        const [name, val] = parts[0];
        const rest = name === 'the server' ? '' : ` · server <b>${mms(s)}</b>`;
        return `<b>${B ? Math.round((val / B) * 100) : 0}%</b> ${name}${rest}`;
      }
      // The composition bar: the request from the browser's side, in time
      // order, each part where it happened.
      function mcomp(op, root) {
        const [from, to] = mspan(op, root);
        const order = (n) => (n.kind === 'server' ? 0 : n.kind === 'field' ? 1 : 2);
        return `<div class="comp" aria-hidden="true">${op.nodes
          .filter((n) => n !== root && mat(n))
          .sort((a, b) => order(a) - order(b))
          .map((n) => `<i class="${mkind(n, mat(n))}" style="${mplace(mat(n), from, to)}"></i>`)
          .join('')}</div>`;
      }
      function maxis(from, to) {
        const t = [0, 0.25, 0.5, 0.75, 1].map(
          (f) => `<span style="left:${f * 100}%">${f ? mms((to - from) * f) : '0'}</span>`,
        );
        return `<div class="msp"></div><div class="maxis">${t.join('')}</div><div class="msp"></div>`;
      }
      // A part's runs on main and this run, with its usual as a dashed line.
      function mhist(v) {
        const runs = data.measurements.runs;
        const all = [
          ...v.past.map((p, i) => ({ val: p, name: `#${runs[i]?.number ?? '?'}` })),
          { val: v.ms, name: 'this', me: true },
        ];
        const got = all.filter((a) => a.val != null).map((a) => a.val);
        const top = Math.max(...got, v.usual ?? 0) * 1.15 || 1;
        const W = 100 / all.length;
        const H = 96;
        const bars = all
          .map((a, i) => {
            const x = i * W + W * 0.18,
              w = W * 0.64;
            const h = a.val == null ? 0 : (a.val / top) * H;
            const fill = a.me ? (v.slower ? 'var(--k-slow)' : 'var(--accent)') : 'var(--bar)';
            const bar =
              a.val == null
                ? `<text x="${x + w / 2}%" y="${H - 4}" text-anchor="middle">–</text>`
                : `<rect x="${x}%" y="${H - h}" width="${w}%" height="${h}" rx="3" fill="${fill}"><title>${esc(a.name)}: ${mms(a.val)}</title></rect>`;
            return `${bar}<text x="${x + w / 2}%" y="${H + 14}" text-anchor="middle">${esc(a.name)}</text>`;
          })
          .join('');
        const uy = v.usual == null ? null : H - (v.usual / top) * H;
        const u =
          uy == null
            ? ''
            : `<line x1="0" x2="100%" y1="${uy}" y2="${uy}" stroke="var(--fg)" stroke-dasharray="3 3" stroke-width="1" opacity=".6"/><text x="0" y="${uy - 4}">usual ${mms(v.usual)}</text>`;
        return `<svg aria-label="Its runs on main and this run">${bars}${u}</svg>`;
      }
      function mdetail(n) {
        const v = mat(n);
        const ch = mchange(v);
        const runsWith = v.past.filter((p) => p != null).length;
        const what =
          n.kind === 'field'
            ? `The resolver for <code>${esc(n.label)}</code>, at <code>${esc(n.path)}</code>${v.calls > 1 ? `: ${v.calls} calls, added up by path, the slowest ${mms(v.slowest)}` : ', called once'}.`
            : esc(Object.hasOwn(MABOUT, n.key) ? MABOUT[n.key] : '');
        const stats = [
          ['This run', mms(v.ms), v.slower ? 'slow' : ''],
          ['Usual', v.usual == null ? `needs 3 runs (has ${runsWith})` : mms(v.usual), ''],
          ['Change', ch.text, ch.cls],
          n.kind === 'field'
            ? [
                'Calls',
                v.calls > 1
                  ? `${v.calls} · slowest ${mms(v.slowest)}${v.span == null ? '' : ` · over ${mms(v.span)}`}`
                  : '1',
                '',
              ]
            : ['Started at', `${mms(v.start)} in`, ''],
        ];
        return `<div class="detail">${what ? `<p class="what">${what}</p>` : ''}<div class="stats">${stats
          .map(([k, val, c]) => `<div class="stat ${c}"><small>${esc(k)}</small><b>${esc(val)}</b></div>`)
          .join('')}</div><div class="hist">${mhist(v)}</div>${v.raw ? `<pre>${esc(v.raw)}</pre>` : ''}</div>`;
      }
      function mrows(op, nodes, from, to, base) {
        return nodes
          .map((n) => {
            const v = mat(n);
            const key = mkey(op, n);
            const k = measures.findIndex((m) => m.op === op.name && m.key === n.key && m.start === mmode);
            const name =
              n.kind === 'field'
                ? `<span class="lbl">${esc(n.label)}</span>${v.calls > 1 ? `<span class="x">×${v.calls}</span>` : ''}`
                : `<span class="lbl plain">${esc(n.title)}</span>${n.title !== n.label && n.key !== 'browser' ? `<span class="x">${esc(n.label)}</span>` : ''}`;
            const row = `<div class="wrow${v.slower ? ' slow' : ''}${msel === key ? ' sel' : ''}" id="measure-${k}" data-sel="${esc(key)}" tabindex="0" role="button" aria-expanded="${msel === key}"><div class="wname" style="--d:${Math.max(0, n.depth - base)}"><i class="dot ${mkind(n, v)}"></i>${name}</div><div class="mtrack"><div class="mgrid"></div><i class="wbar ${mkind(n, v)}" style="${mplace(v, from, to)}"></i></div><div class="wval">${mms(v.ms)}</div></div>`;
            return row + (msel === key ? mdetail(n) : '');
          })
          .join('');
      }
      // Opened: the request as the browser saw it, then inside the server,
      // zoomed in to the server's own axis.
      // With no server row, its phases and fields join the request's own
      // axis.
      function mfall(op, root) {
        const nodes = op.nodes.filter((n) => mat(n));
        const [from, to] = mspan(op, root);
        const server = nodes.find((n) => n.kind === 'server');
        const inner = nodes.filter((n) => n.depth >= 2);
        const outer = server ? nodes.filter((n) => n.depth <= 1) : nodes;
        const head = `<div class="fall"><h3>The request <span>as the browser saw it</span></h3><div class="wgrid">${maxis(from, to)}${mrows(op, outer, from, to, 0)}`;
        if (!server || !inner.length) return `${head}</div></div>`;
        const s = mat(server);
        const edge = (t) => Math.min(100, Math.max(0, ((t - from) / (to - from || 1)) * 100));
        const fan = `<div class="msp"></div><svg class="fan" viewBox="0 0 100 26" preserveAspectRatio="none" aria-hidden="true"><polygon points="${edge(s.start).toFixed(2)},0 ${edge(s.start + s.ms).toFixed(2)},0 100,26 0,26"/></svg><div class="msp"></div>`;
        return `${head}${fan}</div><h3>Inside the server <span>${mms(s.ms)}, zoomed in</span></h3><div class="wgrid">${maxis(0, s.ms)}${mrows(op, inner, s.start, s.start + s.ms, 2)}</div></div>`;
      }
      function drawMeasures() {
        const M = data.measurements;
        const on = M.environment ? ` on ${M.environment}` : '';
        $('measures-sub').textContent = M.runs.length
          ? `This run${on}, against the median of main's last ${M.runs.length} run${M.runs.length === 1 ? '' : 's'}${M.usualEnvironment ? ` on ${M.usualEnvironment}` : ''}`
          : `This run${on}; main has no earlier runs to compare it with yet`;
        document
          .querySelectorAll('#measures-card .mswitch button')
          .forEach((b) => b.setAttribute('aria-selected', String(b.dataset.mode === mmode)));
        $('measures').innerHTML = M.ops.length
          ? M.ops
              .map((op) => {
                const root = mroot(op);
                const v = root && mat(root) && mlane(op, root);
                if (!v)
                  return `<div class="lane none"><button type="button" class="sum" disabled><div class="name"><div class="opn"><small>request</small>${esc(op.name)}</div><div class="why">${esc(mmode === 'cold' ? op.noCold : 'Ran only as this run’s cold start')}</div></div><div class="comp mempty"></div><div class="num"><span class="mbig">–</span><span class="mchip">${mmode === 'cold' ? 'warm only' : 'cold only'}</span></div><div class="mspark"></div><span></span></button></div>`;
                const slowParts = op.nodes.filter((n) => mat(n)?.slower).length;
                const ch = mchange(v);
                const open = mopen.has(op.name);
                const chip =
                  slowParts && !v.slower
                    ? `<span class="mchip slow">${slowParts} part${slowParts === 1 ? '' : 's'} slower</span>`
                    : `<span class="mchip ${ch.cls}">${esc(ch.text)}</span>`;
                return `<div class="lane${slowParts ? ' slow' : ''}${open ? ' open' : ''}"><button type="button" class="sum" data-op="${esc(op.name)}" aria-expanded="${open}"><div class="name"><div class="opn"><small>request</small>${esc(op.name)}</div><div class="why">${mwhy(op, root)}</div></div>${mcomp(op, root)}<div class="num"><span class="mbig">${mbig(v.ms)}</span>${chip}</div><div class="mspark">${mspark(v)}</div><svg class="chev" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3l5 5-5 5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></button>${open ? mfall(op, root) : ''}</div>`;
              })
              .join('')
          : '<p class="msub">No measurements this run.</p>';
        $('measures')
          .querySelectorAll('button.sum[data-op]')
          .forEach((b) =>
            b.addEventListener('click', () => {
              const o = b.dataset.op;
              mopen.has(o) ? mopen.delete(o) : mopen.add(o);
              keepFocus(drawMeasures);
            }),
          );
        $('measures')
          .querySelectorAll('.wrow')
          .forEach((r) => {
            const pick = () => {
              msel = msel === r.dataset.sel ? null : r.dataset.sel;
              keepFocus(drawMeasures);
            };
            r.addEventListener('click', pick);
            r.addEventListener('keydown', (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                pick();
              }
            });
          });
        $('measures-notes').innerHTML = (M.notes ?? []).map((n) => `<li>${esc(n)}</li>`).join('');
      }
      document.querySelectorAll('#measures-card .mswitch button').forEach((b) =>
        b.addEventListener('click', () => {
          mmode = b.dataset.mode;
          drawMeasures();
        }),
      );
      // Needs attention's link to a measurement: its start shown, its
      // request opened and its row picked.
      function showMeasure(k) {
        const m = measures[k];
        mmode = m.start;
        mopen.add(m.op);
        msel = JSON.stringify([m.op, m.key]);
        drawMeasures();
        reveal($('measure-' + k));
      }
      // A step's recent runs as small bars from zero, to scale with each other:
      // one per run, oldest first, this run last; each opens its run.
      function spark(s) {
        // As many earlier times as there are earlier runs, this run's last.
        const all = [...s.past.slice(0, N), ...Array(Math.max(0, N - s.past.length)).fill(null), s.seconds];
        const vals = all.filter((v) => v != null);
        const max = Math.max(...vals, 0.001);
        return `<span class="minibars" data-spark="${s.i - 1}">${all
          .map((v, i) => {
            if (v == null) return `<span class="none" title="Didn't run"></span>`;
            const h = Math.max(2, Math.round((v / max) * 22));
            if (i === N)
              return `<span class="b ${s.conclusion === 'failure' ? 'bad' : s.slower ? 'slow' : 'this'}" data-i="${i}" style="height:${h}px"></span>`;
            return `<a class="b" data-i="${i}" href="${esc(data.runs[i].url)}" target="_blank" rel="noopener" aria-label="Run #${data.runs[i].number}: ${fmt(v)}" style="height:${h}px"></a>`;
          })
          .join('')}</span>`;
      }

      // The tests: a tree of folders, files and describe blocks, or a flat list
      // of flows; filters for the groups worth reading.
      function drawTests() {
        const g = groups;
        const filters = [
          ['all', 'All', tests],
          ['failed', 'Failed', g.failed],
          ['slower', 'Slower', g.slower],
          ['flaky', 'Flaky', g.flaky],
          ['rerun', 'Re-run', g.rerun],
        ];
        $('chips').innerHTML = filters
          .filter(([k, , l]) => k === 'all' || l.length)
          .map(
            ([k, label, l]) =>
              `<button type="button" class="chip" data-f="${k}" aria-pressed="${state.filter === k}">${label}<span class="n">${l.length}</span></button>`,
          )
          .join('');
        $('chips')
          .querySelectorAll('.chip')
          .forEach((c) =>
            c.addEventListener('click', () => {
              state.filter = c.dataset.f;
              // All: the groups holding failures open, as at load; a filter: everything.
              state.open = new Set(state.filter === 'all' ? failedGroups() : ['*']);
              drawTests();
            }),
          );
        const tree = tests.some((t) => t.file);
        $('tests-title').innerHTML =
          `${Nouns} <small>${tests.length} ${nouns} · ${g.failed.length} failed · ${g.slower.length} slower · ${g.flaky.length} flaky · ${tree ? 'by folder, file and describe block, ' : ''}slowest first</small>`;
        const q = state.q.trim().toLowerCase();
        const pool = (state.filter === 'all' ? tests : filters.find((f) => f[0] === state.filter)[2]).filter(
          (t) => !q || `${t.folder}${t.file} ${t.block} ${t.title}`.toLowerCase().includes(q),
        );
        const html = [
          `<div class="row head"><span>Name</span><span class="num">This run</span><span class="num">Usual</span><span class="num">Last ${N + 1} runs</span></div>`,
        ];
        if (!pool.length) html.push(`<div class="empty">No ${nouns} match.</div>`);
        const sum = (l) => l.reduce((n, t) => n + t.seconds, 0);
        const usum = (l) => (l.every((t) => t.usual != null) ? l.reduce((n, t) => n + t.usual, 0) : null);
        const groupBy = (l, k) => {
          const m = new Map();
          l.forEach((t) => {
            const key = k(t);
            if (!m.has(key)) m.set(key, []);
            m.get(key).push(t);
          });
          return [...m].sort((a, b) => sum(b[1]) - sum(a[1]));
        };
        const isOpen = (id) => Boolean(q) || state.open.has('*') || state.open.has(id);
        const groupRow = (id, depth, label, list) => {
          const bad = list.some((t) => t.result === 'failed');
          return `<div class="row group" role="treeitem" tabindex="0" aria-expanded="${isOpen(id)}" data-id="${esc(id)}" style="padding-left:${6 + depth * 18}px"><span class="name ${isOpen(id) ? 'open' : ''}"><span class="caret">▸</span>${bad ? '<span class="res bad">✖</span>' : ''}<span class="t">${marked(label)}</span> <span class="count">${list.length}</span></span><span class="num">${fmt(sum(list))}</span><span class="num muted">${fmt(usum(list))}</span><span></span></div>`;
        };
        const leaf = (t, depth) => {
          const ti = tests.indexOf(t);
          const res =
            t.result === 'failed'
              ? ['bad', '✖']
              : t.result === 'passed on re-run'
                ? ['warn', '↻']
                : t.result === 'skipped'
                  ? ['skip', '–']
                  : ['ok', '✓'];
          const dots = [...t.hist.slice(0, N), ...Array(Math.max(0, N - t.hist.length)).fill(''), t.result]
            .map((h, i) => {
              const cls = `${h === 'failed' ? 'bad' : h === 'passed on re-run' ? 'rerun' : h === '' || h === 'skipped' ? 'none' : ''} ${i === N ? 'this' : ''} ${t.edited.includes(i) ? 'changed' : ''}`;
              const href = i === N ? (data.run?.url ?? '#') : data.runs[i].url;
              return `<a href="${esc(href)}" target="_blank" rel="noopener" aria-label="${runName(i)}: ${esc(h || 'no result')}" class="${cls}" data-h="${i}"></a>`;
            })
            .join('');
          const href =
            t.path && data.run
              ? `https://github.com/${data.repo}/blob/${data.run.sha}/${t.path.split('/').map(encodeURIComponent).join('/')}#L${t.line}`
              : '';
          const codeOpen = state.code.has(ti);
          const yaml = /\.ya?ml$/.test(t.path);
          const code =
            t.code && codeOpen
              ? `<div class="code hl"><div class="path"><span>${esc(t.path)}</span>${href ? `<a href="${esc(href)}" target="_blank" rel="noopener">Open on GitHub ↗</a>` : ''}</div><pre>${t.code.map(([n, line, hit]) => `<span data-n="${n}" class="${hit ? 'hit' : ''}">${highlight(line, yaml)}</span>`).join('')}</pre></div>`
              : '';
          const name = href
            ? `<a class="t" href="${esc(href)}" target="_blank" rel="noopener" title="Open ${esc(t.path)} at line ${t.line}">${marked(t.title)}</a>`
            : `<span class="t">${marked(t.title)}</span>`;
          const slow = t.slower
            ? `<span class="delta" data-slow="${ti}" tabindex="0" aria-label="Slower than usual, ${pct(t.seconds, t.usual)}">⚠</span>`
            : '';
          return `<div class="row" role="treeitem" data-ti="${ti}" style="padding-left:${6 + depth * 18 + 12}px"><span class="name"><span class="res ${res[0]}">${res[1]}</span>${name}${t.code ? `<button type="button" class="codebtn" data-code="${ti}" aria-expanded="${codeOpen}">${codeOpen ? 'Hide code' : 'Show code'}</button>` : ''}</span><span class="num ${t.slower ? 'slowtxt' : ''}">${slow}${fmt(t.seconds)}</span><span class="num muted">${fmt(t.usual)}</span><span class="dots" data-t="${ti}">${dots}</span>${t.message ? message('failmsg', `t${ti}`, t.message, yaml) : ''}${code}</div>`;
        };
        const slowest = (l) => [...l].sort((a, b) => b.seconds - a.seconds);
        if (!tree) {
          slowest(pool).forEach((t) => html.push(leaf(t, -0.7)));
        } else {
          for (const [folder, inF] of groupBy(pool, (t) => t.folder)) {
            const fileDepth = folder ? 1 : 0;
            if (folder) {
              html.push(groupRow(folder, 0, '📁 ' + folder, inF));
              if (!isOpen(folder)) continue;
            }
            for (const [file, inFile] of groupBy(inF, (t) => t.file)) {
              const fid = folder + file;
              if (file) {
                html.push(groupRow(fid, fileDepth, file, inFile));
                if (!isOpen(fid)) continue;
              }
              for (const [block, inB] of groupBy(inFile, (t) => t.block)) {
                const bid = fid + ' › ' + block;
                if (block) {
                  html.push(groupRow(bid, fileDepth + 1, block, inB));
                  if (!isOpen(bid)) continue;
                }
                slowest(inB).forEach((t) => html.push(leaf(t, fileDepth + (block ? 2 : 1))));
              }
            }
          }
        }
        const el = $('tree');
        el.innerHTML = html.join('');
        el.querySelectorAll('.group').forEach((row) => {
          const toggle = () => {
            const id = row.dataset.id;
            if (state.open.has('*')) state.open = new Set(allIds());
            state.open.has(id) ? state.open.delete(id) : state.open.add(id);
            keepFocus(drawTests);
          };
          row.addEventListener('click', toggle);
          row.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              toggle();
            }
          });
        });
        el.querySelectorAll('[data-slow]').forEach((s) => {
          const t = tests[+s.dataset.slow];
          bindTip(
            s,
            () =>
              `<b>Slower than usual: ${pct(t.seconds, t.usual)}</b><br>${fmt(t.seconds)} this run, usually ${fmt(t.usual)}<br><span class="k">Usual is the middle time of the earlier runs it passed in</span>`,
          );
        });
        el.querySelectorAll('.codebtn').forEach((b) =>
          b.addEventListener('click', () => {
            const i = +b.dataset.code;
            state.code.has(i) ? state.code.delete(i) : state.code.add(i);
            keepFocus(drawTests);
          }),
        );
        el.querySelectorAll('.dots').forEach((d) => {
          const t = tests[+d.dataset.t];
          d.querySelectorAll('a').forEach((dot) =>
            bindTip(dot, () => {
              const i = +dot.dataset.h;
              const r = i === N ? data.run : data.runs[i];
              const h = i === N ? t.result : t.hist[i] || 'no result';
              const time = i === N ? t.seconds : t.times[i];
              const edited = t.edited.includes(i)
                ? `<br>✎ <b>${esc(t.path.split('/').pop())} changed since this branch's previous run</b>`
                : '';
              return `<b>${runName(i)}</b> · ${esc(h)}<br><span class="k">${esc(t.title)}</span>${time != null ? `<br><span class="k">Time</span> ${fmt(time)}` : ''}${r ? `<br><span class="k">Commit</span> ${esc(short(r.sha))} on ${esc(r.branch)}` : ''}${edited}${i === N ? '' : '<br><span class="k">Click to open that run</span>'}`;
            }),
          );
        });
      }

      // Redraws with `draw`, then gives keyboard focus back to the control that
      // had it, found again by its data attribute: a redraw replaces every
      // element, and focus would otherwise fall back to the page.
      function keepFocus(draw) {
        const a = document.activeElement;
        const key = ['data-id', 'data-msg', 'data-code', 'data-go', 'data-op', 'data-sel'].find((k) =>
          a?.hasAttribute(k),
        );
        const value = key ? a.getAttribute(key) : null;
        draw();
        if (key) [...document.querySelectorAll(`[${key}]`)].find((e) => e.getAttribute(key) === value)?.focus();
      }

      // Scrolls to a place on the page and lights it up for a moment.
      function reveal(el) {
        if (!el) return;
        el.scrollIntoView({
          block: 'center',
          behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
        });
        el.classList.remove('flash');
        void el.offsetWidth;
        el.classList.add('flash');
      }
      function showStep(i) {
        reveal($('step-' + i));
      }
      // Opens the tree down to a test (clearing a filter that hides it), then goes there.
      function showTest(ti) {
        const t = tests[ti];
        const shown = state.filter === 'all' || (groups[state.filter] || []).includes(t);
        if (!shown) state.filter = 'all';
        if (state.q) {
          state.q = '';
          $('q').value = '';
        }
        if (!state.open.has('*'))
          [t.folder, t.folder + t.file, t.folder + t.file + ' › ' + t.block].forEach((id) => state.open.add(id));
        drawTests();
        reveal(document.querySelector(`#tree [data-ti="${ti}"]`));
      }
      function allIds() {
        const ids = [];
        tests.forEach((t) => {
          ids.push(t.folder, t.folder + t.file, t.folder + t.file + ' › ' + t.block);
        });
        return [...new Set(ids)];
      }

      document.addEventListener(
        'click',
        (e) => {
          const b = e.target.closest('.msgmore');
          if (!b) return;
          e.stopPropagation();
          const key = b.dataset.msg;
          openMessages.has(key) ? openMessages.delete(key) : openMessages.add(key);
          keepFocus(key.startsWith('a') ? render : drawTests);
        },
        true,
      );
      $('q').addEventListener('input', (e) => {
        state.q = e.target.value;
        drawTests();
      });
      $('expand').addEventListener('click', () => {
        state.open = new Set(['*']);
        drawTests();
      });
      $('collapse').addEventListener('click', () => {
        state.open = new Set();
        drawTests();
      });
      render();
      let resizing = 0;
      addEventListener('resize', () => {
        cancelAnimationFrame(resizing);
        resizing = requestAnimationFrame(() => redrawCharts());
      });
    