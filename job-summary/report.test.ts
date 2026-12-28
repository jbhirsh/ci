import { describe, expect, it } from 'vitest';
import { buildModel } from './model.ts';
import { pack, pagesBase, repack, report, reportUrl, split, template } from './report.ts';
import { modelOf, runPage } from './test-page.ts';
import type { Model } from './model.ts';
import type { Measurement } from '../probe/results.ts';

type Win = typeof globalThis;
/**
 * A model with one of everything the page draws.
 */
const model = (): Model => ({
  repo: 'jbhirsh/ci',
  workflow: 'CI',
  job: 'Check',
  noun: 'test',
  problem: '',
  run: {
    number: 12,
    url: 'https://gh/job/12',
    sha: 'abcdef1234',
    branch: 'feat',
    when: '2026-10-29T10:00:00Z',
  },
  seconds: 70,
  usual: 60,
  steps: [
    {
      i: 1,
      name: 'Set up',
      start: 0,
      seconds: 5,
      conclusion: 'success',
      usual: 5,
      slower: false,
      past: [5, 5, null],
    },
    {
      i: 2,
      name: 'Test',
      start: 5,
      seconds: 65,
      conclusion: 'failure',
      usual: 50,
      slower: true,
      past: [50, 52, 49],
    },
  ],
  runs: [
    {
      number: 9,
      url: 'https://pages/runs/9/check/',
      sha: 'aaa1111',
      branch: 'main',
      when: '2026-10-28T10:00:00Z',
      seconds: 55,
      conclusion: 'success',
    },
    {
      number: 10,
      url: 'https://gh/job/10',
      sha: 'bbb2222',
      branch: 'feat',
      when: '2026-10-28T12:00:00Z',
      seconds: 62,
      conclusion: 'failure',
    },
    {
      number: 11,
      url: 'https://pages/runs/11/check/',
      sha: 'ccc3333',
      branch: 'main',
      when: '2026-10-29T08:00:00Z',
      seconds: 58,
      conclusion: 'success',
    },
  ],
  tests: [
    {
      name: 'a/x.test.mjs › block › </script><img src=x onerror=alert(1)>',
      folder: 'a/',
      file: 'x.test.mjs',
      block: 'block',
      title: '</script><img src=x onerror=alert(1)>',
      path: 'a/x.test.mjs',
      line: 4,
      seconds: 3,
      usual: 1,
      result: 'failed',
      slower: false,
      flaky: true,
      message: Array.from({ length: 14 }, (_, i) => `line ${i + 1}`).join('\n'),
      hist: ['passed', 'failed', 'passed'],
      times: [1, 2, 1],
      edited: [1],
      code: [[4, "it('x', () => {", true]],
    },
    {
      name: 'a/y.test.mjs › keeps it',
      folder: 'a/',
      file: 'y.test.mjs',
      block: '',
      title: 'keeps it',
      path: '',
      line: 1,
      seconds: 4,
      usual: 1,
      result: 'passed',
      slower: true,
      flaky: false,
      message: '',
      hist: ['passed', '', 'passed'],
      times: [1, null, 1],
      edited: [],
      code: null,
    },
  ],
  notes: [['Simulator', 'iPhone 17 Pro']],
  load: [
    { t: 0, load: 300, busy: 95 },
    { t: 30, load: 40, busy: 20 },
    { t: 60, load: 30, busy: 15 },
  ],
  settle: 80,
});

/**
 * An element the page drew, to click or check.
 */
function el(w: Win, selector: string) {
  const found = w.document.querySelector(selector);
  if (!(found instanceof w.HTMLElement)) throw new Error(`no ${selector}`);
  return found;
}

/**
 * The report page, run in jsdom.
 */
function open(m: Model) {
  return runPage(report(m), (window) => {
    window.matchMedia = (() => ({ matches: false })) as unknown as Win['matchMedia'];
    window.HTMLElement.prototype.scrollIntoView = () => {};
    window.alert = () => {
      throw new Error('the page ran a test name as HTML');
    };
  });
}

describe('pack', () => {
  it('writes data that no string can break out of a script element with, its tests without their names', () => {
    const m = { ...model(), job: '</script><b>' };
    const page = `const data = ${pack(m)};`;
    expect(page).not.toContain('</script');
    const read = modelOf(page);
    expect(read.job).toBe(m.job);
    expect(read.tests?.map((t) => t.title)).toEqual(m.tests?.map((t) => t.title));
    expect(read.tests?.[0]).not.toHaveProperty('name');
  });

  it('keeps times to 0.1 ms, none rounded to nothing', () => {
    const [first] = model().tests ?? [];
    const tests = [{ ...first, seconds: 0.000001, usual: null, times: [1.234567, 0, null] }];
    expect(modelOf(pack({ ...model(), tests })).tests?.[0]).toMatchObject({
      seconds: 0.0001,
      usual: null,
      times: [1.2346, 0, null],
    });
  });

  it('keeps a run with no tests, or no reports, as it was', () => {
    expect(modelOf(pack({ ...model(), tests: [] })).tests).toEqual([]);
    expect(modelOf(pack({ ...model(), tests: null })).tests).toBeNull();
  });
});

describe('repack', () => {
  const old = `<p>x</p><script>\n  // notes\n  const data = ${JSON.stringify(model()).replace(/</g, '\\u003c')};\n  document.title = data.job;\n</script>`;

  it('packs a page published with plain data, its script now a module', async () => {
    const page = repack(old) ?? '';
    expect(page).toContain('<p>x</p><script type="module">\n  // notes\n  const data = await ');
    expect(page).toContain('\n  document.title = data.job;\n</script>');
    expect(modelOf(page).tests?.[0].title).toBe(model().tests?.[0].title);
    expect((await runPage(page, () => {})).document.title).toBe('Check');
  });

  it('rewrites only the script that holds the data', () => {
    expect(repack(`<script>head();</script>${old}`)).toContain(
      '<script>head();</script><p>x</p><script type="module">',
    );
  });

  it('leaves alone a packed page and one it cannot read', () => {
    expect(repack(report(model()))).toBeNull();
    expect(repack('<p>check</p>')).toBeNull();
    expect(repack('const data = {"a":1};')).toBeNull();
    expect(repack('<script>const data = {oops};</script>')).toBeNull();
  });
});

describe('split', () => {
  it('leaves alone a page with no packed module script', () => {
    expect(split('<p>check</p>')).toBeNull();
    expect(split('<script type="module">draw();</script>')).toBeNull();
  });
});

describe('report', () => {
  it("fills the template's data slot, however it's laid out", () => {
    const page = '<p>x</p><script>\n  const data = /* __REPORT_DATA__ */ null;\n</script>';
    const filled = report(model(), page);
    expect(filled).toContain('<script>\n  const data = await (async (packed) => {');
    expect(modelOf(filled).repo).toBe('jbhirsh/ci');
    expect(() => report(model(), '<p>no slot</p>')).toThrow('report.html has no data slot');
    expect(template()).toContain('__REPORT_DATA__');
  });

  it('draws the verdict and what needs attention', async () => {
    const w = await open(model());
    const $ = (s: string) => w.document.querySelector(s);
    expect(w.document.title).toBe('Check · run #12');
    expect($('#title')?.textContent).toBe('Check 1 of 2 tests failed');
    expect($('#facts')?.textContent).toContain('Usual 1m 00s 17% slower');
    const tags = [...w.document.querySelectorAll('#attention .tag')].map((t) => t.textContent);
    expect(tags).toEqual(['Failed', 'Flaky', 'Slower', 'Slower']);
  });

  it('draws the steps, sorted by a column pressed', async () => {
    const w = await open(model());
    const $ = (s: string) => w.document.querySelector(s);
    expect(w.document.querySelectorAll('#steps tbody tr')).toHaveLength(2);
    const sort = el(w, '#steps .sortbtn[data-k="seconds"]');
    sort.click();
    expect(el(w, '#steps .sortbtn[data-k="seconds"]').closest('th')?.getAttribute('aria-sort')).toBe('ascending');
    expect(w.document.activeElement?.getAttribute('data-k')).toBe('seconds');
    el(w, '#steps .sortbtn[data-k="seconds"]').click();
    expect(w.document.querySelector('#steps tbody tr')?.id).toBe('step-2');
    expect($('#step-2 .seg.bad')).not.toBeNull();
    // A long step name is cut short on the page, whole in its tooltip.
    expect($('#step-2 .stepname')?.getAttribute('title')).toBe('Test');
  });

  it('draws the history, the notes and the load', async () => {
    const w = await open(model());
    const $ = (s: string) => w.document.querySelector(s);
    expect(w.document.querySelectorAll('#history rect.bar')).toHaveLength(4);
    expect($('#history text')).not.toBeNull();
    expect($('#notes')?.textContent).toBe('SimulatoriPhone 17 Pro');
    expect($('#load polyline')).not.toBeNull();
    expect($('#stepkey')?.textContent).toContain('2 Test');
    expect($('#foot')?.textContent).toContain('run #12');
  });

  it('draws steps that ran at once as one band with one badge, and names them all', async () => {
    const m = model();
    const step = m.steps[1]!;
    m.steps = [
      m.steps[0]!,
      { ...step, i: 2, name: 'Lint', start: 5, seconds: 40 },
      { ...step, i: 3, name: 'Types', start: 5, seconds: 65 },
      { ...step, i: 4, name: 'Deps', start: 5, seconds: 1 },
    ];
    const w = await open(m);
    expect(w.document.querySelectorAll('#load rect.band')).toHaveLength(2);
    const badges = [...w.document.querySelectorAll('#load .badge')];
    expect(badges.map((b) => b.textContent)).toEqual(['1', '2–4']);
    expect(badges[1]?.getAttribute('aria-label')).toBe('Step 2: Lint, Step 3: Types, Step 4: Deps');
    expect(w.document.querySelectorAll('#stepkey button')).toHaveLength(4);
  });

  it('starts a badge after a wide one before it, never under it', async () => {
    const m = model();
    const step = m.steps[1]!;
    m.seconds = 100;
    m.steps = [
      ...[10, 11, 15].map((i) => ({ ...step, i, start: 0, seconds: 4.5 })),
      { ...step, i: 16, start: 4.5, seconds: 20 },
    ];
    const w = await open(m);
    const [pill, circle] = ['rect', 'circle'].map((tag) => w.document.querySelector(`#load .badge ${tag}`)!);
    const end = Number(pill.getAttribute('x')) + Number(pill.getAttribute('width'));
    expect(Number(circle.getAttribute('cx')) - Number(circle.getAttribute('r'))).toBeGreaterThan(end);
  });

  it('shows a test name as text, never as HTML', async () => {
    const w = await open(model());
    expect(w.document.querySelector('#tree img')).toBeNull();
    expect(w.document.querySelector('#attention img')).toBeNull();
  });

  it('opens a failed test with its code, and a long message to its first lines', async () => {
    const w = await open(model());
    const row = w.document.querySelector('#tree [data-ti="0"]');
    expect(row?.querySelector('.code .hit')?.textContent).toContain("it('x', () => {");
    expect(row?.querySelector('a.t')?.getAttribute('href')).toBe(
      'https://github.com/jbhirsh/ci/blob/abcdef1234/a/x.test.mjs#L4',
    );
    const more = el(w, '#tree [data-ti="0"] .msgmore');
    expect(more.textContent).toBe('Show all 14 lines');
    more.click();
    expect(w.document.querySelector('#tree [data-ti="0"] .msgmore')?.textContent).toBe('Show less');
    expect(w.document.querySelector('#tree [data-ti="0"] .dots a.changed')?.getAttribute('data-h')).toBe('1');
  });

  it('filters the tests, and goes to one from Needs attention', async () => {
    const w = await open(model());
    const chip = el(w, '.chip[data-f="slower"]');
    chip.click();
    expect(w.document.querySelectorAll('#tree [data-ti]')).toHaveLength(1);
    const item = el(w, '#attention [data-go="test:0"]');
    item.click();
    expect(w.document.querySelector('.chip[aria-pressed="true"]')?.getAttribute('data-f')).toBe('all');
    expect(w.document.querySelector('#tree [data-ti="0"]')?.classList.contains('flash')).toBe(true);
    el(w, '.chip[data-f="all"]').click();
    expect(w.document.querySelector('#tree [data-ti="0"]')).not.toBeNull();
    // Enter on a control inside an item is left to that control.
    const key = () => new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    const onButton = key();
    el(w, '#attention [data-go="test:0"] .msgmore').dispatchEvent(onButton);
    expect(onButton.defaultPrevented).toBe(false);
    const onItem = key();
    el(w, '#attention [data-go="test:0"]').dispatchEvent(onItem);
    expect(onItem.defaultPrevented).toBe(true);
  });

  it('keeps its state readable to a screen reader and a keyboard', async () => {
    const m = model();
    if (m.run) m.run.when = 'not a time';
    const w = await open(m);
    expect(w.document.getElementById('crumbs')?.textContent).not.toContain('Invalid');
    const search = w.document.getElementById('q');
    if (!(search instanceof w.HTMLInputElement)) throw new Error('no search box');
    search.value = 'x';
    search.dispatchEvent(new w.Event('input'));
    const groups = [...w.document.querySelectorAll('#tree .group')];
    expect(groups.length).toBeGreaterThan(0);
    expect(groups.map((g) => g.getAttribute('aria-expanded'))).toEqual(groups.map(() => 'true'));
    const link = w.document.querySelector('#history a');
    link?.dispatchEvent(new w.FocusEvent('focus'));
    expect(w.document.getElementById('tip')?.textContent).toContain('Run #9');
  });

  it('keeps keyboard focus on the control that redrew the tree', async () => {
    const w = await open(model());
    for (const selector of ['#tree .codebtn', '#tree .msgmore']) {
      const button = el(w, selector);
      button.focus();
      button.click();
      expect(w.document.activeElement?.className).toBe(button.className);
      expect(w.document.activeElement).not.toBe(button);
    }
    const row = el(w, '#tree .group');
    const id = row.dataset.id;
    row.focus();
    row.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(w.document.activeElement?.getAttribute('data-id')).toBe(id);
    expect(w.document.activeElement).not.toBe(row);
  });

  it('hides what it has nothing for', async () => {
    const w = await open({
      ...model(),
      tests: null,
      runs: [],
      usual: null,
      notes: [],
      load: [],
      problem: 'the run could not be read',
    });
    const hidden = (id: string) => el(w, `#${id}`).hidden;
    expect(hidden('tests-card')).toBe(true);
    expect(hidden('history-card')).toBe(true);
    expect(hidden('notes-card')).toBe(true);
    expect(hidden('problem-card')).toBe(false);
    expect(w.document.getElementById('facts')?.textContent).toContain('No usual time yet');
  });
});

/** Measurements where `name`'s browser time is slower than its last 3 main runs. */
function measured(name = 'games', given?: Measurement[], usualMs = 230) {
  const rows: Measurement[] = given ?? [
    { name, phase: 'loaded', start: 'cold', ms: 800 },
    { name, phase: 'db-open', start: 'cold', ms: 40, atMs: 1 },
    { name, phase: 'total', start: 'cold', ms: 300 },
    { name, phase: 'browser', start: 'cold', ms: 1200, responseStartMs: 1150 },
    { name, phase: 'total', start: 'warm', ms: 34 },
    { name, phase: 'field.games', label: '<b>Query.games</b>', start: 'warm', ms: 20, atMs: 2 },
    { name, phase: 'browser', start: 'warm', ms: 410, responseStartMs: 300 },
    { name: 'session', phase: 'browser', start: 'warm', ms: 200, responseStartMs: 100 },
  ];
  const past = [3, 2, 1].map((n) => ({
    run: {
      id: n,
      run_number: n,
      html_url: `https://gh/run/${n}`,
      head_branch: 'main',
      head_sha: 'a',
      created_at: '2026-10-28T10:00:00Z',
    },
    job: { name: 'P', conclusion: 'success', started_at: null, completed_at: null },
    tests: null,
    recorded: false,
    seconds: null,
    measurements: {
      environment: 'production',
      values: [{ name, phase: 'browser', start: 'warm' as const, ms: usualMs }],
    },
  }));
  return buildModel({
    repo: 'o/r',
    workflow: 'W',
    job: 'P',
    noun: 'test',
    now: 0,
    run: null,
    current: null,
    steps: [],
    problem: '',
    tests: null,
    past: [],
    located: new Map(),
    changed: [],
    reportOf: () => '',
    notes: [],
    load: [],
    settle: null,
    measurements: {
      results: {
        version: 1,
        driver: 'web',
        target: '',
        environment: 'preview',
        measurements: rows,
        notes: ['cold carried by: <i>games</i>'],
      },
      past,
    },
  }).measurements;
}

describe('the measurements card', () => {
  it.each([
    ['missing', model()],
    ['null', { ...model(), measurements: null }],
  ])('is hidden with its measurements %s', async (_, m) => {
    expect(el(await open(m), '#measures-card').hidden).toBe(true);
  });

  it('draws a lane per request, warm first, and its slower part in Needs attention', async () => {
    const w = await open({ ...model(), measurements: measured() });
    const all = (s: string) => [...w.document.querySelectorAll(s)];
    expect(el(w, '#measures-card').hidden).toBe(false);
    expect(el(w, '#measures-sub').textContent).toBe(
      "This run on preview, against the median of main's last 3 runs on production",
    );
    expect(all('#measures .lane').map((l) => l.querySelector('.opn')?.textContent)).toEqual([
      'requestgames',
      'requestsession',
    ]);
    expect(el(w, '#measures .lane.slow .mbig').textContent).toBe('410ms');
    expect(el(w, '#measures .lane.slow .mchip').textContent).toBe('+78%');
    expect(el(w, '#measures-notes').textContent).toBe('cold carried by: <i>games</i>');
    const item = el(w, '#attention [data-go^="measure:"]');
    expect(item.textContent).toContain('games › browser, warm (measurement): 410ms, usually 230ms (+78%)');
    // Opens its request and picks its row.
    item.click();
    expect(el(w, '#measures .wrow.sel').textContent).toContain('Browser');
    expect(el(w, '#measures .detail').textContent).toContain('230ms');
  });

  it('switches to the cold start, saying which request carried it', async () => {
    const w = await open({ ...model(), measurements: measured() });
    el(w, '#measures-card .mswitch button[data-mode="cold"]').click();
    const lanes = [...w.document.querySelectorAll('#measures .lane')];
    expect(lanes[0].querySelector('.why')?.textContent).toBe('67% starting up · server 300ms');
    expect(lanes[1].classList.contains('none')).toBe(true);
    expect(lanes[1].textContent).toContain('games carried this run’s cold start');
    el(w, '#measures button.sum[data-op="games"]').click();
    const names = [...w.document.querySelectorAll('#measures .wname')].map((n) => n.textContent);
    expect(names).toEqual(['Browser', 'Loading the codeloaded', 'Servertotal', 'Opening the databasedb-open']);
    // A row picked shows its details, needing 3 runs for a usual; picked again, it closes.
    const row = () => el(w, '#measures .wrow[data-sel*="db-open"]');
    row().focus();
    row().dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(el(w, '#measures .detail').textContent).toContain('needs 3 runs (has 0)');
    expect(el(w, '#measures .detail pre').textContent).toBe('db-open;dur=40;start=1');
    expect(w.document.activeElement?.getAttribute('data-sel')).toBe(row().dataset.sel);
    row().click();
    expect(w.document.querySelector('#measures .detail')).toBeNull();
  });

  it('writes every name and note as text, never as HTML', async () => {
    const w = await open({ ...model(), measurements: measured('<img src=x onerror=alert(1)>') });
    el(w, '#measures button.sum').click();
    el(w, '#measures .wrow[data-sel*="field.games"]').click();
    expect(w.document.querySelector('#measures img, #measures-notes i, #attention img')).toBeNull();
    expect(el(w, '#measures .detail code').textContent).toBe('<b>Query.games</b>');
  });

  it('judges a lane with no browser row by loading the code plus its server, telling no network share', async () => {
    const rows: Measurement[] = [
      { name: 'games', phase: 'loaded', start: 'cold', ms: 800 },
      { name: 'games', phase: 'total', start: 'cold', ms: 200 },
      { name: 'games', phase: 'browser', start: 'warm', ms: 400, responseStartMs: 300 },
    ];
    const w = await open({ ...model(), measurements: measured('games', rows) });
    el(w, '#measures-card .mswitch button[data-mode="cold"]').click();
    expect(w.document.querySelector('#measures .lane.none')).toBeNull();
    expect(el(w, '#measures .lane .why').textContent).toBe('80% starting up · server 200ms');
    // Loading the code, then the server: the two together.
    expect(el(w, '#measures .lane .mbig').textContent).toBe('1s');
    el(w, '#measures button.sum').click();
    const names = [...w.document.querySelectorAll('#measures .wname')].map((n) => n.textContent);
    expect(names).toEqual(['Loading the codeloaded', 'Servertotal']);
  });

  it("draws a cold-only run with no browser row (probe/node's) as loading, then the server", async () => {
    const rows: Measurement[] = [
      { name: 'Games', phase: 'loaded', start: 'cold', ms: 1600 },
      { name: 'Games', phase: 'db-open', start: 'cold', ms: 40, atMs: 1 },
      { name: 'Games', phase: 'total', start: 'cold', ms: 20 },
    ];
    // Main's usual is the median of both parts' sums, 1,220ms; slower loading makes the lane slow.
    const m = measured('Games', rows);
    const main: Record<string, number[]> = { loaded: [1200, 1250, 1200], total: [20, 20, 20] };
    for (const n of m?.ops[0].nodes ?? []) {
      if (!n.cold) continue;
      n.cold.past = main[n.key] ?? [null, null, null];
      if (n.key === 'loaded') n.cold.slower = true;
    }
    const w = await open({ ...model(), measurements: { ...m, environment: 'local' } as typeof m });
    expect(el(w, '#measures-sub').textContent).toMatch(/^This run on local, against/);
    expect(el(w, '#measures .lane .mbig').textContent).toBe('1.6s');
    expect(el(w, '#measures .lane .mchip').textContent).toBe('+33%');
    expect(el(w, '#measures .lane .mchip').classList.contains('slow')).toBe(true);
    expect(el(w, '#measures .lane .why').textContent).toBe('99% starting up · server 20ms');
    el(w, '#measures button.sum').click();
    const names = [...w.document.querySelectorAll('#measures .wname')].map((n) => n.textContent);
    expect(names).toEqual(['Loading the codeloaded', 'Servertotal', 'Opening the databasedb-open']);
    // The server's bar starts where loading the code ends, not at 0.
    const bar = (key: string) => (el(w, `#measures .wrow[data-sel*='"${key}"'] .wbar`) as HTMLElement).style;
    expect(bar('loaded').left).toBe('0%');
    expect(Number.parseFloat(bar('total').left)).toBeGreaterThan(90);
  });

  it('draws a driver that writes no browser row at all', async () => {
    const rows: Measurement[] = [
      { name: 'feed', phase: 'total', start: 'warm', ms: 50 },
      { name: 'feed', phase: 'field.feed', start: 'warm', ms: 30, atMs: 10 },
      { name: 'list', phase: 'render', start: 'warm', ms: 12 },
    ];
    const w = await open({ ...model(), measurements: measured('feed', rows) });
    const lanes = [...w.document.querySelectorAll('#measures .lane')];
    expect(lanes.map((l) => l.classList.contains('none'))).toEqual([false, false]);
    expect(lanes[0].querySelector('.why')?.textContent).toBe('100% the server');
    // A lane with neither a server nor a start-up: its part's name.
    expect(lanes[1].querySelector('.why')?.textContent).toBe('render');
    expect(lanes[1].querySelector('.mbig')?.textContent).toBe('12ms');
  });

  it("draws the phases and fields of a request with no server row on the request's axis", async () => {
    const rows: Measurement[] = [
      { name: 'games', phase: 'browser', start: 'warm', ms: 400, responseStartMs: 300 },
      { name: 'games', phase: 'db-open', start: 'warm', ms: 40, atMs: 0 },
      { name: 'games', phase: 'field.games', start: 'warm', ms: 20, atMs: 40 },
    ];
    const w = await open({ ...model(), measurements: measured('games', rows) });
    el(w, '#measures button.sum').click();
    const names = [...w.document.querySelectorAll('#measures .wname')].map((n) => n.textContent);
    expect(names).toEqual(['Browser', 'Opening the databasedb-open', 'games']);
    expect(w.document.querySelectorAll('#measures .wgrid')).toHaveLength(1);
    // Needs attention's link to the slower browser row finds it.
    el(w, '#attention [data-go^="measure:"]').click();
    expect(el(w, '#measures .wrow.sel').textContent).toContain('Browser');
    // Every row Needs attention could name has a place on the page.
    for (const [k, m] of (measured('games', rows)?.rows ?? []).entries())
      if (m.start === 'warm') expect(w.document.getElementById(`measure-${k}`)).not.toBeNull();
  });

  it('draws a repeated field as long as its calls spanned, saying so beside its calls', async () => {
    const rows: Measurement[] = [
      { name: 'games', phase: 'browser', start: 'warm', ms: 200, responseStartMs: 150 },
      { name: 'games', phase: 'total', start: 'warm', ms: 100 },
      {
        name: 'games',
        phase: 'field.games.wishlist.votes',
        label: 'Game.votes',
        start: 'warm',
        ms: 60,
        calls: 30,
        slowestMs: 2.4,
        atMs: 21,
        spanMs: 3.1,
      },
    ];
    const w = await open({ ...model(), measurements: measured('games', rows) });
    el(w, '#measures button.sum').click();
    const row = () => el(w, '#measures .wrow[data-sel*="votes"]');
    // Inside the server, on its 100 ms: from 21 for 3.1, not for 60.
    expect(row().querySelector<HTMLElement>('.wbar')?.getAttribute('style')).toBe('left:21.00%;width:3.10%');
    expect(row().querySelector('.wval')?.textContent).toBe('60ms');
    row().click();
    expect(el(w, '#measures .detail').textContent).toContain('30 · slowest 2.4ms · over 3.1ms');
    expect(el(w, '#measures .detail pre').textContent).toBe(
      'field.games.wishlist.votes;dur=60;desc="Game.votes";calls=30;slowest=2.4;start=21;span=3.1',
    );
  });

  it.each([
    [30, '+30ms'],
    [0, '≈ usual'],
  ])('says how much more a part took when its usual is 0ms, never Infinity times: %ims', async (ms, chip) => {
    const rows: Measurement[] = [{ name: 'games', phase: 'browser', start: 'warm', ms }];
    const w = await open({ ...model(), measurements: measured('games', rows, 0) });
    expect(el(w, '#measures .lane .mchip').textContent).toBe(chip);
    el(w, '#measures button.sum').click();
    el(w, '#measures .wrow').click();
    expect(el(w, '#measures .detail').textContent).not.toContain('Infinity');
  });

  it('says when there was nothing to measure', async () => {
    const none = measured();
    if (!none) throw new Error('no measurements');
    const w = await open({
      ...model(),
      measurements: { ...none, ops: [], rows: [], runs: [], environment: '' },
    });
    expect(el(w, '#measures').textContent).toBe('No measurements this run.');
    expect(el(w, '#measures-sub').textContent).toBe('This run; main has no earlier runs to compare it with yet');
  });
});

describe('reportUrl and pagesBase', () => {
  it("names a run's report on the repository's Pages site", () => {
    expect(reportUrl('https://jbhirsh.github.io/sift/', 41, 'job-summary-e2e-tests-maestro')).toBe(
      'https://jbhirsh.github.io/sift/runs/41/e2e-tests-maestro/',
    );
    // Every trailing slash goes, and only a leading "job-summary-".
    expect(reportUrl('https://x.io/sift//', 41, 'e2e-job-summary-x')).toBe(
      'https://x.io/sift/runs/41/e2e-job-summary-x/',
    );
    expect(pagesBase('jbhirsh/BoardGames')).toBe('https://jbhirsh.github.io/BoardGames');
    expect(pagesBase('JBHirsh/jbhirsh.github.io')).toBe('https://jbhirsh.github.io');
    expect(pagesBase('nope')).toBe('');
  });
});
