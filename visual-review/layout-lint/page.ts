// Writes the mock-vs-build review page (ci#250), which the owner reviews and ends with Done. Pure:
// it returns HTML, and the CLI writes it beside the pictures. The owner's rules are in the tests.
import type { RoundNote } from './gate.ts';
import type { Row } from './report.ts';
import type { Box } from './types.ts';
import type { Check } from './rules.ts';
import { CLIENT } from './page-client.ts';
import { ZOOM_CSS } from './zoom-client.ts';
import { withRegions } from './regions.ts';
import type { Namer } from './names.ts';
import { must } from '../../lib/must.ts';
import { failsOf } from './page-failed.ts';
import { OUTCOME, esc, unitsOf, passing, headline } from './page-units.ts';
import type { Unit } from './page-units.ts';

export type PageState = {
  name: string;
  /**
   * the picture's file name beside the page and CSS-pixel size. `picture` is its real size when shorter than the
   * screen (top cropped)
   */
  mock?: {
    file: string;
    width: number;
    height: number;
    picture?: { width: number; height: number };
  };
  build: {
    file: string;
    width: number;
    height: number;
    picture?: { width: number; height: number };
  };
  rows: Row[];
  /** the feedback round this state is in, from 1 */
  round?: number;
  /** why the mock was not measured, when it was not */
  notChecked?: string;
  /** what was checked on the whole screen, kind by kind */
  checks?: Check[];
  /** what was checked inside one component of the build */
  checksIn?: (box: Box, item?: string) => Check[];
  /** iOS or desktop; when not given it is read from the name's prefix (phone-, desk-) */
  platform?: Platform;
  /** the regions of the feature on each picture, from `data-lint-feature` or the manifest's `feature` selectors */
  features?: { mock?: { name: string; box: Box }[]; build?: { name: string; box: Box }[] };
  /** the build item that holds an item in the page (the DOM's nesting), for the outline of parts */
  containerOf?: (item: string) => string | undefined;
  /** names for the pieces and the places they sit in, read from the two screens */
  namer?: Namer;
  /** the boxes of the words, controls and icons on each picture, so a crop is never cut through one */
  pieces?: { mock?: Box[]; build?: Box[] };
};

export type Platform = 'ios' | 'desktop';

export type PageInput = {
  title: string;
  states: PageState[];
  lintOutput: string;
  /** the generator's page id: the marker the publish hook looks for */
  page?: string;
  /** the finished rounds, with what each comment said about the rules */
  rounds?: RoundNote[];
  /** when the page was made (ISO), for its "snapshot from" line; now when not given */
  at?: string;
};

/**
 * What failed, as short lines the page lays out as a list. One-piece kinds are one line: "Missing
 * from the build: Save (Toolbar)". Bigger kinds get a counted header, then "@ Toolbar" places and "-
 * Save" pieces. Every name is listed, never "and N more".
 */
const LIST_FOLD = 8;

const CSS = `
:root{--bg:#fbfbfd;--bg2:#f5f5f7;--surface:#fff;--text:#1d1d1f;--text2:#6e6e73;--blue:#0066cc;--fill:#0071e3;--bd:rgba(0,0,0,.08);--sh:0 4px 16px rgba(0,0,0,.08),0 8px 24px rgba(0,0,0,.04);--ring:#ff9f0a;--ok:#1d9e4b;--oktx:#16793a;--badtx:#bd0016;--okbg:rgba(29,158,75,.12);--bad:#d70015;--badbg:rgba(215,0,21,.1);--on:#fff;--sw:rgba(128,128,128,.45)}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){--bg:#000;--bg2:#2c2c2e;--surface:#1c1c1e;--text:#f5f5f7;--text2:#a1a1a6;--blue:#2997ff;--fill:#0a6fe0;--bd:rgba(255,255,255,.1);--sh:0 4px 16px rgba(0,0,0,.5);--ok:#30d158;--okbg:rgba(48,209,88,.16);--bad:#ff453a;--oktx:#30d158;--badtx:#ff6961;--badbg:rgba(255,69,58,.18);color-scheme:dark}}
:root[data-theme="dark"]{--bg:#000;--bg2:#2c2c2e;--surface:#1c1c1e;--text:#f5f5f7;--text2:#a1a1a6;--blue:#2997ff;--fill:#0a6fe0;--bd:rgba(255,255,255,.1);--sh:0 4px 16px rgba(0,0,0,.5);--ok:#30d158;--okbg:rgba(48,209,88,.16);--bad:#ff453a;--oktx:#30d158;--badtx:#ff6961;--badbg:rgba(255,69,58,.18);color-scheme:dark}
*{box-sizing:border-box}
[hidden]{display:none!important}
button,summary,h1,h2,h3,b,figcaption,.mut{text-box:trim-both cap alphabetic}
/* trimmed text has a fractional height; whole pixels keep every box below it on a whole pixel, so glyphs land where the lint measures them */
h1{min-height:19px}h2{min-height:16px}h3{min-height:14px}figcaption{min-height:10px}b{min-height:11px}
body{margin:0;background:var(--bg);color:var(--text);font:15px/22px -apple-system,BlinkMacSystemFont,"SF Pro Text","Helvetica Neue",system-ui,sans-serif;-webkit-font-smoothing:antialiased;padding-block:24px;padding-left:max(16px,env(safe-area-inset-left,0px));padding-right:max(16px,env(safe-area-inset-right,0px))}
main{max-width:760px;margin:0 auto}
h1{font-size:26px;line-height:32px;letter-spacing:-.02em;margin:0}h2{font-size:19px;line-height:26px;letter-spacing:-.01em;margin:0}
.hrow #platform{margin:0 0 0 auto;min-height:0}#picker{justify-content:center}.hrow{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:16px}
.top,.grp{display:flex;gap:8px}.top{justify-content:flex-end}
.mut{color:var(--text2);font-size:13px;line-height:20px;min-height:10px}
.state{margin-bottom:32px}
.card{background:var(--surface);border-radius:18px;box-shadow:var(--sh);padding:18px;margin-bottom:18px}
.hrow2{margin-bottom:8px;display:flex;align-items:stretch;gap:10px;flex-wrap:wrap;min-height:44px}.hrow2 .hd{flex:1 1 200px;width:auto}.hrow2 .grp{flex:none}.cv{position:relative;background:none;border:0;padding:0;width:28px;min-height:44px;justify-content:center;align-items:center;cursor:pointer}.hd{display:flex;align-items:center;gap:10px;width:100%;background:none;border:0;padding:0;font:inherit;color:inherit;text-align:left;cursor:pointer;min-height:44px}
.hd h3{margin:0;font-size:19px;line-height:24px;font-weight:600;letter-spacing:-.01em;flex:1}
.cv{color:var(--text2);display:inline-flex;transition:transform .25s}.card.shut .cv{transform:rotate(180deg)}.card.shut .body{display:none}.card .comp{margin:12px 0 0}.card .more{display:flex;align-items:center;gap:4px;margin:12px 0 0;min-height:44px;padding:0;background:none;border:0;color:var(--accent);font:inherit;font-weight:600;cursor:pointer}.card .more .mut{font-weight:400;color:var(--text2)}.card.shut .hrow2{margin-bottom:0}.cv::after{content:"";position:absolute;inset:-8px}
.pair{display:flex;gap:14px;justify-content:center;flex-wrap:wrap;margin:8px 0 16px}figure{margin:0;min-width:0;max-width:100%}figcaption{color:var(--text2);font-size:13px;text-align:center;margin-top:6px}
/* the picture's own pixels, with no rounding or backdrop of ours: its corners are the app's */
.crop{position:relative;display:block;max-width:100%;background-repeat:no-repeat;border-radius:0;background-color:#2c2c2e;overflow:visible}
.crop svg{position:absolute;inset:0;width:100%;height:100%;overflow:visible;pointer-events:none}
.segw{display:flex;flex-wrap:wrap;align-items:center;justify-content:flex-start;gap:10px 16px;min-height:36px;margin:0 0 14px}
.segw .grp{flex:none}.tog{margin-top:4px}
.fa{white-space:nowrap;position:relative;font:inherit;font-size:13px;font-weight:500;display:inline-flex;align-items:center;gap:6px;min-height:30px;padding:4px 13px 4px 11px;border:0;border-radius:999px;background:var(--bg2);color:var(--text2);cursor:pointer}
.fa::after{content:"";position:absolute;inset:-7px}.seg button::after{content:"";position:absolute;inset:-4px}.fa svg{width:16px;height:16px}.fa[aria-pressed=true]{background:var(--fill);color:var(--on)}
.seg{display:inline-flex;flex-wrap:wrap;justify-content:center;background:var(--bg2);border-radius:10px;padding:3px;gap:8px}
.seg button.num{padding:5.5px 14px 6.5px}.seg button{position:relative;min-width:44px;font:inherit;font-size:13px;font-weight:500;line-height:20px;padding:6px 14px;min-height:36px;border:0;border-radius:8px;background:none;color:var(--text2);cursor:pointer}
.seg button[aria-pressed=true]{background:var(--surface);color:var(--text);box-shadow:0 1px 3px rgba(0,0,0,.14)}
.list{background:var(--bg2);border-radius:14px;overflow:hidden}
.lr{display:flex;align-items:center;gap:10px;padding:2px 12px;border-top:1px solid var(--bd);cursor:pointer;min-height:48px}.lr:first-child{border-top:0}
.di{display:inline-flex;width:28px;height:28px;border-radius:50%;background:var(--surface);align-items:center;justify-content:center;color:var(--blue);flex:none}
.tx{flex:1;min-width:0;min-height:44px;box-sizing:border-box;padding:6px 0;display:flex;align-items:center;gap:10px;border-radius:8px}.lr b{font-weight:600;min-width:104px;max-width:62%}.lr .v{flex:1;color:var(--text2);min-width:0;display:block;overflow-wrap:break-word}
.pk{display:inline-flex;gap:14px;flex:none}
.ib{width:32px;height:32px;padding:0;border-radius:50%;border:0;background:var(--surface);display:inline-flex;align-items:center;justify-content:center;color:var(--text2);box-shadow:0 1px 2px rgba(0,0,0,.12);cursor:pointer;position:relative}.ib::after{content:"";position:absolute;inset:-7px}
.ib.fix[aria-pressed=true]{background:var(--fill);color:var(--on)}.ib.skip[aria-pressed=true]{background:var(--text2);color:var(--surface)}
.lr.skipped b,.lr.skipped .v{opacity:.45;text-decoration:line-through}
.sw{display:inline-block;vertical-align:-5px;width:22px;height:22px;border-radius:50%;box-shadow:inset 0 0 0 1px var(--sw);margin-right:6px}.sw+.arr,.arr{margin:0 4px}.arr.hx{margin:0 8px}
@media (max-width:700px){.hrow2{flex-wrap:wrap}.hrow2 .hd{flex:1 1 0;min-width:0}.hrow2 .cv{order:2}.hrow2 .grp{order:3;flex:1 1 100%;justify-content:flex-end}}
@media (max-width:520px){.grp{flex:1 1 100%;display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}.grp .fa{justify-content:center;min-width:0}#platform .seg,#picker .seg{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);width:100%}#picker .seg.many{grid-auto-flow:row;grid-template-columns:repeat(2,minmax(0,1fr))}#platform,#picker{width:100%}.over .ovh{display:contents}.over .ovh h2{margin-bottom:8px}.over .ovh .grp{margin-bottom:12px}.pagepair .top{flex:1 1 100%}.fa{padding:4px 6px 4px 5px;gap:4px}.tx{flex-direction:column;align-items:flex-start;justify-content:center;gap:2px}.lr b{min-width:0;max-width:none}.lr .v{flex:none;font-size:13px}.sw{width:18px;height:18px;margin-right:4px}.sw+.arr,.arr{margin:0 2px}.arr.hx{margin:0 5px}}
.over{padding:0}
.state>.over{position:sticky;top:0;z-index:20;max-height:46vh;overflow:auto;background:var(--bg);box-shadow:0 8px 12px -8px rgba(0,0,0,.25)}.over figure{display:flex;flex-direction:column-reverse;justify-content:flex-end}.over figcaption{margin:0 0 4px}
.over .pair{margin-top:0;gap:10px;flex-wrap:nowrap;align-items:flex-start;justify-content:flex-start}
.an{opacity:0}.an.go{animation:flash 2.2s ease both}
@keyframes flash{0%{opacity:0}25%{opacity:1}65%{opacity:1}100%{opacity:0}}
.an .ln{stroke:var(--ring);stroke-width:2;fill:none;stroke-linecap:round}.an .dash{stroke-dasharray:4 4}.an .hl{fill:var(--ring);fill-opacity:.38;stroke:var(--ring);stroke-width:2}
.an .tx{font:600 11px -apple-system,system-ui,sans-serif;fill:#1d1d1f}.an .pill{fill:var(--ring)}.an .dot{fill:var(--ring);stroke:#1d1d1f;stroke-width:1.5}
.loc{fill:none;stroke:var(--ring);stroke-width:2;opacity:0}.loc.go{animation:flash 2.2s ease both}
@media (prefers-reduced-motion:reduce){.an.go,.loc.go{animation:none;opacity:1}}
.zb svg{display:block}.card .pair{scroll-margin-top:12px}${ZOOM_CSS}.zin .crop{max-width:none}.zin .an{opacity:1;animation:none}.zb::after{content:"";position:absolute;inset:-6px}.zbar{position:fixed;left:50%;bottom:max(16px,env(safe-area-inset-bottom,0px));transform:translateX(-50%);display:flex;gap:12px;z-index:101}.zb{position:relative;width:32px;height:32px;padding:0;border-radius:50%;border:0;background:var(--surface);color:var(--text);display:grid;place-items:center;cursor:pointer;box-shadow:var(--sh)}.tap{cursor:zoom-in}.ask{position:fixed;left:50%;bottom:max(16px,env(safe-area-inset-bottom,0px));transform:translateX(-50%);width:min(420px,calc(100vw - 32px));z-index:90;padding:11.5px 16px 16px;border-radius:18px;background:var(--surface);box-shadow:var(--sh);border:1px solid var(--bd)}.ask p{margin:0 0 12px;font-size:14px;line-height:20px;color:var(--text)}.askrow{display:flex;gap:10px;justify-content:flex-end}.card figure{padding:22px 0}.tap:active .crop{filter:brightness(1.15)}
.ok summary{cursor:pointer;min-height:44px;display:flex;align-items:center;justify-content:space-between;gap:10px;font-weight:600;list-style:none}.ok summary::-webkit-details-marker{display:none}.ok summary::after{content:"";flex:none;width:8px;height:8px;margin-right:6px;border:solid var(--text2);border-width:0 2px 2px 0;transform:translateY(-2px) rotate(45deg);transition:transform .2s}.ok[open] summary::after{transform:translateY(2px) rotate(-135deg)}.rl{margin:0 0 12px;padding:13.5px 14px 9px;list-style:none;display:flex;flex-direction:column;gap:14px;background:var(--bg2);border-radius:12px}.ok.inner .rl{background:var(--surface);margin-bottom:0}.rh{display:flex;align-items:center;gap:10px;font-size:14px;line-height:20px;font-weight:600;color:var(--text)}.tick{display:inline-flex;width:22px;height:22px;border-radius:50%;background:var(--okbg);flex:none;position:relative}.tick::after{content:"";position:absolute;left:7px;top:5px;width:5px;height:9px;border:solid var(--ok);border-width:0 2px 2px 0;transform:rotate(45deg)}.tick.bad{background:var(--badbg)}.tick.bad::after{content:"×";border:0;transform:none;left:0;top:0;width:22px;height:22px;text-align:center;font:700 17px/20px -apple-system,system-ui,sans-serif;color:var(--bad)}.sr{margin:6px 0 0 32px;padding:0;list-style:none;display:flex;flex-direction:column;gap:6px}.sr li{display:flex;gap:8px;font-size:13px;line-height:19px;color:var(--text2)}.mk{flex:none;width:14px;font-weight:700;color:var(--oktx)}.mk.bad{color:var(--badtx)}.sr .no{display:block;margin-top:2px;color:var(--badtx)}.ok.inner{margin:14px 0 0;padding:0 14px;background:var(--bg2);box-shadow:none}
.ovh{display:flex;align-items:center;justify-content:space-between;gap:10px 12px;flex-wrap:wrap;margin:0 0 10px;min-height:36px}.ovh h2{padding-top:1px}.ovh .grp{margin-left:auto}.tree .tl{margin:0 0 12px;padding:0;list-style:none}.tree{margin:0 0 16px}.tree .tb{display:block;width:100%;min-height:44px;padding:0;border:0;background:none;font:inherit;font-size:14px;line-height:22px;color:var(--blue);text-align:left;cursor:pointer;position:relative}.treeh{margin:0 0 4px;color:var(--text2)}.trow{display:flex;flex-wrap:wrap;align-items:center;gap:12px;border-top:1px solid var(--bd);padding:4px 0}.trow:first-child{border-top:0}.trow .tb{flex:1 1 200px;width:auto;min-width:0;display:flex;flex-direction:column;align-items:flex-start;justify-content:center;gap:0}.trow .tn{color:var(--blue);overflow-wrap:break-word;max-width:100%}.trow .tw{font-size:13px}.trow .grp{flex:none}.why{margin:0 0 8px}@media (max-width:520px){.trow .grp{flex:1 1 100%}.trow{padding-bottom:8px}}
.pk .sw{margin:0;width:18px;height:18px}.hexb{display:inline-block;min-height:22px;margin:0 4px;vertical-align:top;padding:1px 8px;border:0;border-radius:8px;background:var(--surface);color:var(--blue);font:inherit;font-size:13px;line-height:20px;cursor:pointer;position:relative}.hexb::after{content:"";position:absolute;inset:-10px -4px}.pick{display:flex;flex-direction:column;gap:8px}.opt{display:flex;align-items:center;gap:12px;width:100%;min-height:48px;padding:6px;border:0;border-radius:12px;background:var(--bg2);color:var(--text);font:inherit;font-size:13px;line-height:19px;text-align:left;cursor:pointer}.opt[aria-pressed=true]{box-shadow:inset 0 0 0 2px var(--fill)}.smp{flex:none;min-width:96px;max-width:140px;padding:8px 10px;border-radius:8px;font-size:14px;line-height:20px;overflow-wrap:anywhere}.oi b{display:block;font-size:13px;line-height:19px}.fw{margin:0 0 10px}.fw .mut{margin:0}.an.on{opacity:1}.nopiece{box-sizing:border-box;display:flex;align-items:center;text-align:left;padding:12px;border:1px dashed var(--text2);border-radius:10px;color:var(--text2);font-size:13px;line-height:19px;background:var(--bg2)}
.card .pair{justify-content:flex-start;flex-wrap:nowrap}.card .pair.stk{flex-direction:column;align-items:flex-start}.card .pair figure{flex:none}.card figcaption{text-align:left}.fw{margin:0 0 16px}.over .pair{margin-top:4px}.over .pair figure:first-child{margin-left:auto}.over .pair figure:last-child{margin-right:auto}
.seg.gr{display:grid;grid-auto-rows:1fr;width:100%;box-sizing:border-box}.seg.gr button{white-space:normal;min-width:0;overflow-wrap:anywhere}
.ask.inl{position:static;transform:none;left:auto;bottom:auto;width:auto;margin:8px 0;box-shadow:none;background:var(--bg2);z-index:auto}.list .ask.inl{border-radius:0;border:0;border-top:1px solid var(--bd)}.donewrap .ask.inl{margin:0 0 12px}
.grp{display:grid;grid-auto-flow:column;grid-auto-columns:1fr}.grp .fa{justify-content:center}
.fl{display:block}.fh{margin-top:6px;color:var(--text);font-weight:600}.fp{margin-top:2px;font-weight:500}.fb{padding-left:12px;text-indent:-9px}.sr .fold summary{font-weight:500;color:var(--badtx);min-height:44px;justify-content:flex-start;gap:0}.sr .fold summary::after{margin-left:8px}
@media (max-width:520px){.grp.wide{grid-auto-flow:row;grid-template-columns:1fr;row-gap:16px}}
.note,.exc,.miss,.ok{margin:8px 0;padding:10px 14px;border-radius:14px;background:var(--surface);box-shadow:var(--sh);font-size:14px;line-height:21px}
.note b{display:block;padding:0 0 6px}.exc,.miss{padding:15.6px 14px 10.5px}.exc b,.miss b{display:block;font-size:15px;line-height:22px}.exc ul,.miss ul{margin:4px 0 0;padding-left:18px}
.donewrap{margin-top:20px}.pagepair{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 12px;margin:0 0 12px}.snap{margin:10px 0 0;text-align:right}.donebar{display:flex;align-items:center;justify-content:flex-end;gap:12px}.donebar .mut{margin-right:auto}.btn{position:relative;font:600 15px/20px -apple-system,system-ui,sans-serif;min-height:40px;padding:10px 22px;border:0;border-radius:999px;cursor:pointer;white-space:nowrap}.btn::after{content:"";position:absolute;inset:-2px}.btn.sec{background:var(--bg2);color:var(--text2)}
button.done{background:var(--fill);color:var(--on)}
button.done:disabled{opacity:.45;cursor:default}
.mut.snap{font-size:14px;max-width:32em;margin-inline:auto;text-align:center}
pre{font-size:13px;line-height:20px;white-space:pre-wrap;word-break:break-word;background:var(--bg2);border-radius:12px;padding:10px}
`;

/** The two pictures of a state cover different areas: they differ by more than 5% in width or height. */
export function areaDiffers(s: Pick<PageState, 'mock' | 'build'>): boolean {
  const m = s.mock;
  if (!m) return false;
  const off = (a: number, b: number) => Math.abs(a - b) > 0.05 * Math.max(a, b);
  return off(m.width, s.build.width) || off(m.height, s.build.height);
}

/** Wording for a piece one picture lacks when the pictures cover different areas. */
export function softer(t: string) {
  return t
    .replaceAll('Extra in the build', 'Outside the area the mock covers')
    .replaceAll('Missing from the build', 'Outside the area the build covers')
    .replaceAll('Not in the mock', 'Outside the area the mock covers');
}

function sizeOf(p: { width: number; height: number }): [number, number] {
  return [Number(p.width), Number(p.height)];
}

function extras(s: PageState): string {
  const exc = s.rows.filter((r) => r.mark === 'deliberate');
  const warn = s.rows.filter((r) => r.mark === 'warning');
  const none = s.notChecked ? `<div class="note" role="note"><b>Mock not checked</b>${esc(s.notChecked)}</div>` : '';
  // an override is allowed only when the owner has approved that one: it is called out here as a warning
  const list = exc.length
    ? `<div class="exc"><b>Lint overrides (${exc.length}): each needs the owner's approval</b><ul>${exc.map((r) => `<li>${r.n}. ${esc(r.title)}: ${esc(r.detail.replace(/^Deliberate: /, ''))}</li>`).join('')}</ul></div>`
    : '';
  const warns = warn.length
    ? `<div class="exc"><b>Warnings (${warn.length})</b><ul>${warn.map((r) => `<li>${esc(r.title)}: ${esc(r.measured ?? r.detail)}</li>`).join('')}</ul></div>`
    : '';
  // differently sized pictures cover different areas. A piece only one has may lie outside the
  // other's, not missing or extra
  const m = s.mock;
  const scope =
    m && areaDiffers(s)
      ? `<div class="note" role="note"><b>The two pictures cover different areas</b>The mock picture is ${Math.round(m.width)} by ${Math.round(m.height)}px and the build's is ${Math.round(s.build.width)} by ${Math.round(s.build.height)}px. The two pictures show different areas of the screen, so pieces outside the other picture's area are not compared.</div>`
      : '';
  return none + scope + list + warns;
}

/**
 * A `failedText` as HTML: a line per line, headings for "@", "> " pieces and "- " bullets. Lists over
 * `LIST_FOLD` fold under their header, never cut. The page script matches this for group checks.
 */
export function failHtml(text: string): string {
  const row = (line: string) => {
    const mark = line.slice(0, 2);
    const cls = mark === '@ ' ? 'fl fh' : mark === '> ' ? 'fl fp' : mark === '- ' ? 'fl fb' : 'fl';
    const body = mark === '@ ' || mark === '> ' ? line.slice(2) : mark === '- ' ? `\u2022 ${line.slice(2)}` : line;
    return `<span class="${cls}">${esc(body)}</span>`;
  };
  const blocks: { head: string; n: number; rest: string[] }[] = [];
  for (const line of text.split('\n')) {
    const m = /^(.+) \((\d+)\)$/.exec(line) ?? /^((\d+) differences)$/.exec(line);
    if (m) blocks.push({ head: must(m[1]), n: Number(m[2]), rest: [] });
    else if (blocks.length && /^[@>-] /.test(line)) must(blocks[blocks.length - 1]).rest.push(line);
    else blocks.push({ head: line, n: 0, rest: [] });
  }
  return blocks
    .map((b) => {
      const head = b.rest.length || b.n ? (b.head.endsWith('differences') ? b.head : `${b.head} (${b.n})`) : b.head;
      if (!b.rest.length) return row(head);
      return b.n > LIST_FOLD
        ? `<span class="fl"><details class="fold"><summary>${esc(head)}</summary>${b.rest.map(row).join('')}</details></span>`
        : `${row(head)}${b.rest.map(row).join('')}`;
    })
    .join('');
}

/** The checks that ran, kind by kind, which a person opens from "N passing checks". */
function matched(s: PageState, units: readonly Unit[]): string {
  if (!s.rows.some((r) => r.mark === 'matched')) return '';
  const checks = passing(
    s.checks ?? [],
    units.flatMap((u) => failsOf(u.items, u.title)),
  );
  const list = checks
    .filter((c) => c.n > 0)
    .map((c) => {
      const rules = c.rules.map(
        (r) =>
          `<li><span class="mk${r.failedText ? ' bad' : ''}">${r.failedText ? '×' : '✓'}</span><span>${esc(r.text)}${r.failedText ? `<span class="no">Failed: ${failHtml(r.failedText)}</span>` : ''}</span></li>`,
      );
      return `<li><div class="rh"><span class="tick${c.failed.length ? ' bad' : ''}"></span>${esc(c.label)}</div><ul class="sr">${rules.join('')}</ul></li>`;
    })
    .join('');
  const html = `<details class="ok"><summary>${headline(checks)}, whole screen</summary>${list ? `<ul class="rl">${list}</ul>` : ''}</details>`;
  return areaDiffers(s) ? softer(html) : html;
}

function misses(rounds: readonly RoundNote[]): string {
  if (rounds.length === 0) return '';
  const body = rounds
    .map(
      (r) =>
        `<div class="miss"><b>Round ${r.n}: ${r.comments.length} comments</b><ul>${r.comments
          .map(
            (c) =>
              `<li>${esc(c.state)}: ${esc(c.text)}<br><span class="mut">${OUTCOME[c.outcome]}: ${esc(c.rule ?? c.note ?? '')}</span></li>`,
          )
          .join('')}</ul></div>`,
    )
    .join('');
  return `<section><h2>Misses, round by round</h2>${body}</section>`;
}

const PREFIX: [RegExp, Platform][] = [
  [/^(phone|ios)[-_ ]/i, 'ios'],
  [/^(desk|desktop)[-_ ]/i, 'desktop'],
];

/** iOS or desktop: what the manifest says, else the name's prefix (phone-, desk-); a name with neither has none. */
export function platformOf(s: Pick<PageState, 'name' | 'platform'>): Platform | undefined {
  return s.platform ?? PREFIX.find(([re]) => re.test(s.name))?.[1];
}

/** What a person calls a screen: its name without the platform it sits under, as a word ("phone-default" is "Default"). */
export function labelOf(s: Pick<PageState, 'name' | 'platform'>): string {
  const prefix = PREFIX.find(([re]) => re.test(s.name))?.[0];
  const bare = prefix ? s.name.replace(prefix, '') : s.name;
  const words = bare.replace(/[-_]+/g, ' ').trim() || s.name;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * States named "base--part" and their "base" are one screen. The picker shows one screen button and
 * a row of states ("Toolbar": Closed, Sort open, Keywords open).
 */
export function groupOf(
  s: Pick<PageState, 'name' | 'platform'>,
  all: Pick<PageState, 'name' | 'platform'>[],
): { group?: string; sub?: string } {
  const base = must(s.name.split('--')[0]);
  if (all.filter((o) => o.name.split('--')[0] === base).length < 2) return {};
  const part = s.name.includes('--') ? s.name.slice(base.length + 2) : '';
  const words = part.replace(/[-_]+/g, ' ').trim();
  return {
    group: labelOf({ name: base, platform: s.platform }),
    sub: words ? words.charAt(0).toUpperCase() + words.slice(1) : 'Closed',
  };
}

/**
 * The page's HTML. The look is The Game Room's: Apple-like, its color tokens, light and dark.
 */
export function pageHtml(input: PageInput): string {
  const at = input.at ?? new Date().toISOString();
  const unitsFor = input.states.map((s) => unitsOf(s.name, s.rows, s.checksIn, s.containerOf, s.namer));
  const states = input.states
    .map(
      (s, i) =>
        `<section class="state" id="state-${esc(s.name)}"><div class="over"></div>${extras(s)}<div class="tree"></div><div class="units"></div>${matched(s, must(unitsFor[i]))}</section>`,
    )
    .join('');
  const data = JSON.stringify({
    // each crop's box is worked out here, once, not at every load of the page (regions.ts)
    states: withRegions(
      input.states.map((s, i) => ({
        name: s.name,
        label: labelOf(s),
        ...groupOf(s, input.states),
        features: s.features ?? {},
        pieces: s.pieces ?? {},
        platform: platformOf(s) ?? '',
        files: { mock: s.mock?.file, build: s.build.file },
        size: {
          ...(s.mock ? { mock: sizeOf(s.mock) } : {}),
          build: sizeOf(s.build),
        },
        shown: {
          ...(s.mock?.picture ? { mock: sizeOf(s.mock.picture) } : {}),
          ...(s.build.picture ? { build: sizeOf(s.build.picture) } : {}),
        },
        areas: areaDiffers(s),
        units: areaDiffers(s)
          ? (JSON.parse(softer(JSON.stringify(unitsFor[i]))) as (typeof unitsFor)[number])
          : must(unitsFor[i]),
      })),
    ),
  }).replace(/</g, '\\u003c');
  return `<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(input.title)}</title>
<meta name="claude:viewport-fit-sides" content="cover">
${input.page ? `<meta name="layout-lint-review" content="${esc(input.page)}">\n` : ''}<style>${CSS}</style>
<main>
<div class="hrow"><h1>${esc(input.title)}</h1></div>
${states}
${misses(input.rounds ?? [])}
<section class="donewrap" id="doneproper" aria-label="Done: send your decisions to the agent"><div class="pagepair"><span class="mut">Every screen on this page</span><div class="top" id="top"></div></div><div class="donebar"><span class="mut" id="donemsg"></span><button class="btn sec" id="reset" type="button">Reset</button><button class="btn done" id="done" type="button">Done, send to agent</button></div><p class="mut snap">This page is a snapshot from <time datetime="${esc(at)}">${esc(at)}</time>. Changes made since then appear after the rebuild.</p></section>
</main>
<script type="application/json" id="data">${data}</script>
<script>${CLIENT}</script>
`;
}
