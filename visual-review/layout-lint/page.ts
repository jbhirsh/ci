// Writes the mock-vs-build review page (ci#250) for the owner to comment on and finish with
// Done: for each state the mock and the build side by side, the measured list under them
// (plain words, a red `!` to fix, a yellow `!` deliberate, a blue `i` a note, a green check matched), numbered
// pins on the pictures that match the list, an eye on each row, and a wrench and an X to say
// fix or not fixing. Pure: it returns the HTML, and the CLI writes it beside the pictures.
// What the page does is in page-client.ts; the owner's rules for it are in the tests.

import type { Row } from './report.ts';
import { CLIENT } from './page-client.ts';

export type PageState = {
  name: string;
  /** the picture's file name beside the page, and its size in CSS pixels */
  mock?: { file: string; width: number; height: number };
  build: { file: string; width: number; height: number };
  rows: Row[];
};

export type PageInput = { title: string; states: PageState[]; lintOutput: string };

const esc = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string,
  );

const SVG = (inner: string) =>
  `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
const ICON = {
  fix: SVG('<circle cx="12" cy="12" r="10"/><path d="M12 7v6M12 16.5v.01"/>'),
  deliberate: SVG(
    '<path d="M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17v.01"/>',
  ),
  note: SVG('<circle cx="12" cy="12" r="10"/><path d="M12 11v6M12 7.5v.01"/>'),
  matched: SVG('<circle cx="12" cy="12" r="10"/><path d="M8 12.5l3 3 5-6"/>'),
};
const WRENCH = SVG(
  '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.4 2.4-2.6-.6-.6-2.6z"/>',
);
const X = SVG('<path d="M6 6l12 12M18 6L6 18"/>');
const CLASS = { fix: 'f', deliberate: 'x', note: 'n', matched: 'p' } as const;
const LABEL = { fix: 'Fix', deliberate: 'Deliberate', note: 'Note', matched: 'Matched' } as const;

const CSS = `
:root{--bg:#0f1114;--fg:#e8eaed;--mut:#9aa3ae;--bd:#2a2f36;--card:#171a1f;--a:#5aa2ff;--bad:#fb923c;--red:#f87171;--yel:#facc15;--grn:#4ade80;color-scheme:dark}
@media (prefers-color-scheme:light){:root:not([data-theme="dark"]){--bg:#f6f7f9;--fg:#171a1f;--mut:#58616d;--bd:#d6dae0;--card:#fff;--a:#1368d6;--bad:#c2410c;--red:#dc2626;--yel:#b45309;--grn:#16a34a;color-scheme:light}}
:root[data-theme="light"]{--bg:#f6f7f9;--fg:#171a1f;--mut:#58616d;--bd:#d6dae0;--card:#fff;--a:#1368d6;--bad:#c2410c;--red:#dc2626;--yel:#b45309;--grn:#16a34a;color-scheme:light}
body{background:var(--bg);color:var(--fg);font:14px/20px system-ui,sans-serif;max-width:900px;margin-inline:auto;padding-block:16px;padding-left:max(16px,env(safe-area-inset-left,0px));padding-right:max(16px,env(safe-area-inset-right,0px))}
h1{font-size:20px;line-height:28px;margin:0 0 8px}h2{font-size:16px;line-height:24px;margin:0 0 8px}
.mut{color:var(--mut);font-size:13px;line-height:20px}
.state{background:var(--card);border:1px solid var(--bd);border-radius:10px;padding:10px;margin:12px 0}
.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;max-width:520px;margin:0 auto 8px}
figure{margin:0;min-width:0}figcaption{text-align:center}
.shot{position:relative;overflow:hidden;border-radius:8px;border:1px solid var(--bd);background:#000}
.shot img{position:absolute;inset:0;width:100%;height:100%;display:block}
.ring{position:absolute;box-sizing:border-box;display:none;outline:1px solid var(--bad);outline-offset:3px}
.pin{position:absolute;display:none;width:16px;height:16px;border-radius:50%;background:var(--bad);color:#000;font:700 10px/16px system-ui;text-align:center}
.pin.on{display:block;animation:pulse .9s ease-in-out 2,fade .5s ease-out 1.8s forwards}.ring.on{display:block}
@keyframes pulse{0%,100%{box-shadow:0 0 0 0 transparent}50%{box-shadow:0 0 0 5px color-mix(in srgb,var(--bad) 35%,transparent)}}
@keyframes fade{to{opacity:0}}
.callout{display:none;margin:0 auto 8px;max-width:520px;padding:8px 10px;border:1px solid var(--bd);border-left:3px solid var(--bad);border-radius:8px;font-size:13px;line-height:20px;cursor:pointer}
.callout.on{display:block}.callout b{display:block;font-size:14px;line-height:22px}
.row{display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:6px 0;box-shadow:0 1px 0 var(--bd)}
.rows>.row:last-child{box-shadow:none}
.ic{flex:none;display:flex;align-items:center;justify-content:center;width:20px;height:22px}
.f{color:var(--red)}.x{color:var(--yel)}.n{color:var(--a)}.p{color:var(--grn)}
.row>div{min-width:0;flex:1 1 140px}.t{display:block;font-weight:600;line-height:22px}.d{color:var(--mut);font-size:13px}
.pick{flex:none;display:flex;gap:6px;margin-left:auto;align-self:center}
.pick label,.eye{box-sizing:border-box;position:relative;display:flex;align-items:center;justify-content:center;width:44px;height:44px;border:1px solid var(--bd);border-radius:8px;background:none;color:var(--mut);cursor:pointer;padding:0}
.pick label:has(input:checked){background:var(--a);border-color:var(--a);color:#000}
.pick label:has(input:focus-visible),.eye:focus-visible{outline:2px solid var(--fg);outline-offset:2px}
.pick input{position:absolute;opacity:0;inset:0;width:100%;height:100%;margin:0;cursor:pointer}
.pick label.w svg{transform:translate(1.25px,-1.45px)}
.nf>.mut{font-weight:600;margin-top:10px}
.donebar{display:flex;align-items:center;gap:10px;margin-top:12px;flex-wrap:wrap}
button.done{font:600 14px system-ui;background:var(--a);color:#000;border:0;border-radius:8px;min-height:44px;padding:0 18px;cursor:pointer}
button.done:disabled{opacity:.5;cursor:default}
pre{font-size:13px;line-height:20px;white-space:pre-wrap;word-break:break-word;background:var(--bg);border:1px solid var(--bd);border-radius:6px;padding:6px}
`;

function row(stateName: string, r: Row): string {
  const k = `${stateName}.${r.n}`;
  const pick =
    // a note asks nothing, so it has no fix or not-fixing choice
    r.mark === 'matched' || r.mark === 'note'
      ? ''
      : `<div class="pick" data-row="${esc(k)}"><label class="w" title="Fix it">${WRENCH}<input type="radio" name="${esc(k)}" value="fix" aria-label="Fix item ${r.n}"></label><label title="Not fixing">${X}<input type="radio" name="${esc(k)}" value="skip" aria-label="Not fixing item ${r.n}"></label></div>`;
  return `<div class="row"><span class="ic ${CLASS[r.mark]}" role="img" aria-label="${LABEL[r.mark]}">${ICON[r.mark]}</span><div><span class="t">${r.n}. ${esc(r.title)}</span><span class="d">${esc(r.detail)}</span></div>${pick}</div>`;
}

function figure(state: PageState, side: 'mock' | 'build'): string {
  const pic = state[side];
  if (!pic) return '';
  return `<figure><div class="shot" data-state="${esc(state.name)}" data-side="${side}" data-w="${Number(pic.width)}" data-h="${Number(pic.height)}" style="aspect-ratio:${Number(pic.width)}/${Number(pic.height)}"><img src="${esc(pic.file)}" alt="${side} ${esc(state.name)}"></div><figcaption class="mut">${side === 'mock' ? 'Mock' : 'Build'}</figcaption></figure>`;
}

/** The page's HTML. */
export function pageHtml(input: PageInput): string {
  const states = input.states
    .map(
      (s) =>
        `<section class="state" id="state-${esc(s.name)}"><h2>${esc(s.name)}</h2><div class="grid">${figure(s, 'mock')}${figure(s, 'build')}</div><div class="callout" role="status"></div><div class="rows">${s.rows.map((r) => row(s.name, r)).join('')}</div><div class="nf" hidden><div class="mut">Not fixing</div></div></section>`,
    )
    .join('');
  const data = JSON.stringify({
    states: input.states.map((s) => ({ name: s.name, rows: s.rows })),
  }).replace(/</g, '\\u003c');
  return `<title>${esc(input.title)}</title>
<meta name="claude:viewport-fit-sides" content="cover">
<style>${CSS}</style>
<h1>${esc(input.title)}</h1>
<p class="mut" id="pincheck"></p>
${states}
<div class="donebar"><button class="done" id="done" type="button" disabled>Done</button><span class="mut" id="donemsg"></span></div>
<details><summary class="mut">What the lint printed</summary><pre>${esc(input.lintOutput)}</pre></details>
<script type="application/json" id="data">${data}</script>
<script>${CLIENT}</script>
`;
}
