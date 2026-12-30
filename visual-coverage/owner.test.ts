import { describe, expect, it } from 'vitest';
import type { Offered, Page, Step } from './keys.ts';
import { look, ownerPass, ownerSwitch, press } from './owner.ts';
import type { Lead, Owner } from './owner.ts';
import { Unsettled } from './settle.ts';

interface Control {
  name: string;
  kind: string;
  sig: string;
  presses: boolean;
  mode: boolean;
  href: string;
}
const button = (name: string, more: Partial<Control> = {}): Control => ({
  name,
  kind: 'BUTTON||',
  sig: 'pill',
  presses: true,
  mode: false,
  href: '',
  ...more,
});
const link = (name: string, href: string): Control => button(name, { kind: 'A||', presses: false, href });

interface State {
  /** the pop-ups open, by name */
  open: string[];
  controls: Control[];
  heading?: string;
  /** the pop-ups' role, a dialog by default */
  roles?: string[];
}
/** What a press leads to, by the state's id and the control's name. */
type Moves = Record<string, Record<string, string>>;

/** A page of an invented app: its states, and which press leads where. */
function fake(states: Record<string, State>, moves: Moves = {}) {
  let now = 'home';
  let before = '';
  const log = {
    pressed: [] as string[],
    clicks: [] as unknown[],
    settled: 0,
    pushed: [] as string[],
  };
  let path = '/';
  const screen = () => {
    const s = states[now];
    return {
      open: s.open.map((name, i) => ({ role: s.roles?.[i] ?? 'dialog', name })),
      controls: s.controls,
      headings: s.heading ? [s.heading] : [],
      shape: JSON.stringify([s.heading ?? '', s.controls.map((c) => c.name)]),
    };
  };
  const identity = () => JSON.stringify([screen().open, screen().shape]);
  const page = {
    evaluate: (expr: string) => {
      if (expr.startsWith('(window.__before = ')) return Promise.resolve((before = identity()));
      if (expr.endsWith('!== window.__before')) return Promise.resolve(identity() !== before);
      if (expr.startsWith('location.pathname === ')) {
        const want = JSON.parse(/=== (".*?") \|\|/.exec(expr)![1]) as string;
        if (want !== path) {
          log.pushed.push(want);
          path = want;
        }
        return Promise.resolve(undefined);
      }
      return Promise.resolve(screen());
    },
    locator: (sel: string) => ({
      nth: (n: number) => ({
        click: (options: { trial?: boolean }) => {
          if (options.trial) return Promise.resolve();
          log.clicks.push([sel, n, options]);
          const nth = Number(/\d+/.exec(sel)![0]);
          // A nameless button is told from another by its place.
          const name = states[now].controls[nth].name || (nth ? `#${nth}` : '');
          log.pressed.push(`${now}:${name}`);
          if (name === 'Stuck') return Promise.reject(new Error('not clickable\nmore'));
          if (name === 'Hangs') return Promise.reject(new Unsettled('hung'));
          now = moves[now]?.[name] ?? now;

          return Promise.resolve();
        },
      }),
    }),
  } as unknown as Page;
  const owner = (more: Partial<Owner> = {}): Owner => ({
    switch: () => {
      if (states[`${now}+`]) now = `${now}+`;

      return Promise.resolve();
    },
    settled: () => Promise.resolve(void log.settled++),
    ...more,
  });
  return {
    page,
    log,
    owner,
    go: (id: string, at = path) => {
      now = id;
      path = at;
    },
    state: () => now,
  };
}

const at = (route: string, open: string[] = [], steps: Step[] = [], role = 'dialog'): Offered => ({
  key: route,
  route,
  path: route,
  open: open.map((name) => ({ role, name })),
  steps,
});

/** Runs the pass over a fake app: the state each path loads, and the pages the visitor has. */
async function pass(
  f: ReturnType<typeof fake>,
  leads: Lead[],
  {
    loads = { '/': 'home' },
    visited = ['/'],
    paths,
    route = (path: string) => path,
    backwards = false,
    each,
    onLoad,
  }: {
    loads?: Record<string, string>;
    visited?: string[];
    paths?: string[];
    route?: (path: string) => string;
    /** the last share walks first, as when its page is the quickest */
    backwards?: boolean;
    /** runs the shares its own way */
    each?: <T>(items: readonly T[], task: (page: Page, item: T) => Promise<void>) => Promise<unknown>;
    /** called before every load */
    onLoad?: (path: string, steps: Step[]) => Promise<void>;
  } = {},
) {
  const offered: Offered[] = [];
  const skipped: string[] = [];
  /** every load asked for: its path and steps */
  const loaded: [string, Step[]][] = [];
  const owner = f.owner(paths ? { paths } : {});
  await ownerPass(
    {
      each: async (items, task) => {
        if (each) return each(items, task);
        for (const item of backwards ? items.toReversed() : items) await task(f.page, item);
      },
      replayTo: async (path, steps) => {
        loaded.push([path, steps]);
        await onLoad?.(path, steps);
        if (!loads[path]) throw new Error(`no page at ${path}\nstack`);
        f.go(loads[path], path);
        for (const step of steps) {
          if (step.kind === 'switch') await owner.switch(f.page);
          else if (step.kind === 'owner') await press(f.page, step, owner);
        }
      },
      add: (o) => void offered.push(o),
      skipped,
      routeOf: (path) => ({ route: route(path), visited: visited.includes(path) }),
    },
    owner,
    leads,
  );
  return { offered, keys: offered.map((o) => o.key), skipped, loaded };
}

describe('ownerSwitch', () => {
  it('switches, stays on a page both have, and waits for the app', async () => {
    const f = fake({ home: { open: [], controls: [] } });
    f.go('home', '/a');
    await ownerSwitch(f.page, '/a', f.owner());
    expect(f.log.pushed).toEqual([]);
    expect(f.log.settled).toBe(1);
  });

  it('opens an owner-only page again, its address folded as the browser folds it', async () => {
    const f = fake({ home: { open: [], controls: [] } });
    f.go('home', '/');
    await ownerSwitch(f.page, '/my plays?x=1', f.owner());
    expect(f.log.pushed).toEqual(['/my%20plays']);
  });
});

describe('press', () => {
  const app = () =>
    fake(
      { home: { open: [], controls: [button('Open'), button('Same')] }, sheet: { open: ['S'], controls: [] } },
      { home: { Open: 'sheet' } },
    );

  // A pager that draws late: without it, the recorded place of "Turn down" holds "Approve".
  const sheet = () =>
    fake(
      {
        home: { open: [], controls: [button('Next page'), button('Turn down'), button('Approve')] },
        done: { open: ['Done'], controls: [] },
      },
      { home: { 'Turn down': 'done', Approve: 'done' } },
    );

  it('follows a control that moved, never pressing what took its place', async () => {
    const f = sheet();
    expect(await press(f.page, { scope: 'body', nth: 2, name: 'Turn down' }, f.owner())).toBe(true);
    expect(f.log.pressed).toEqual(['home:Turn down']);
  });

  it('presses nothing when the control is gone', async () => {
    const f = sheet();
    const step: Step = { scope: 'body', nth: 2, name: 'Previous page' };
    await expect(press(f.page, step, f.owner())).rejects.toThrow('"Previous page" is not on the screen');
    expect(f.log.pressed).toEqual([]);
  });

  it('takes the nearest of two controls with one name', async () => {
    const f = fake({ home: { open: [], controls: [button('Edit'), button('Other'), button('X'), button('Edit')] } });
    await press(f.page, { scope: 'body', nth: 2, name: 'Edit' }, f.owner());
    expect(f.log.clicks).toEqual([['[data-crawl="3"]', 0, { timeout: 30_000 }]]);
  });

  it('clicks the control by its place, then waits for the app when the screen changed', async () => {
    const f = app();
    expect(await press(f.page, { scope: 'body', nth: 0, name: 'Open' }, f.owner())).toBe(true);
    expect(f.log.clicks).toEqual([['[data-crawl="0"]', 0, { timeout: 30_000 }]]);
    expect(f.log.settled).toBe(1);
  });

  it('says so when nothing changed, and waits for nothing more', async () => {
    const f = app();
    expect(await press(f.page, { scope: 'body', nth: 1, name: 'Same' }, f.owner())).toBe(false);
    expect(f.log.settled).toBe(0);
  });

  it('gives a known click the hang limit to be ready, and the search’s click the short one', async () => {
    const trials: unknown[] = [];
    const f = app();
    const locator = f.page.locator.bind(f.page);
    f.page.locator = ((sel: string) => {
      const at = locator(sel).nth(0);
      const click = async (o: { timeout: number; trial?: boolean }) => {
        if (o.trial) trials.push(o.timeout);
        await at.click(o);
      };
      return { nth: () => ({ click }) };
    }) as unknown as typeof f.page.locator;
    await press(f.page, { scope: 'body', nth: 1, name: 'Same' }, f.owner());
    f.page.waitForFunction = () => Promise.resolve(undefined);
    await press(f.page, { scope: 'body', nth: 1, name: 'Same' }, f.owner(), true);
    expect(trials).toEqual([3000, 30_000]);
  });

  it('waits for a change a click is known to make, when it comes after the page settled', async () => {
    const f = app();
    const waits: unknown[] = [];
    f.page.waitForFunction = (expr, _arg, options) => {
      waits.push([expr.endsWith('!== window.__before'), options]);
      f.go('sheet');

      return Promise.resolve();
    };
    expect(await press(f.page, { scope: 'body', nth: 1, name: 'Same' }, f.owner(), true)).toBe(true);
    expect(waits).toEqual([[true, { timeout: 30_000 }]]);
    expect(f.log.settled).toBe(1);
  });

  it('says so when a known change never comes', async () => {
    const f = app();
    f.page.waitForFunction = () => {
      return Promise.reject(new Error('page.waitForFunction: Timeout 30000ms exceeded.'));
    };
    expect(await press(f.page, { scope: 'body', nth: 1, name: 'Same' }, f.owner(), true)).toBe(false);
    expect(f.log.settled).toBe(0);
  });
});

describe('look', () => {
  const unnamed = button('');
  it('finds what the switch added, counting controls that share a name and kind', async () => {
    const hers = [unnamed, unnamed, unnamed, button('Share', { kind: 'A||' }), button('Share'), button('Pencil')];
    const f = fake({
      home: { open: [], controls: [unnamed, unnamed, button('Share')] },
      'home+': { open: [], controls: hers },
    });
    const lead = await look(f.page, at('/'), f.owner());
    expect(lead!.at).toEqual(at('/'));
    expect(lead!.extra).toEqual([unnamed, button('Share', { kind: 'A||' }), button('Pencil')]);
    // Once for the visitor's screen to finish, once for hers.
    expect(f.log.settled).toBe(2);
  });

  it('is nothing when the switch adds nothing', async () => {
    const f = fake({ home: { open: [], controls: [button('A')] } });
    expect(await look(f.page, at('/'), f.owner())).toBeUndefined();
  });
});

const SWITCH = { scope: 'body', nth: 0, name: 'owner', kind: 'switch' };
const click = (nth: number, name: string) => ({ scope: 'body', nth, name, kind: 'owner' });
const lead = (offered: Offered, ...extra: Control[]): Lead => ({ at: offered, extra });

describe('ownerPass, on more than one page', () => {
  const edit = button('Edit');
  const other = button('Other');
  const app = () =>
    fake(
      {
        home: { open: [], controls: [edit, other] },
        sheet: { open: ['Sheet'], controls: [link('Log', '/log')] },
        log: { open: [], controls: [] },
      },
      { home: { Edit: 'sheet', Other: 'sheet' } },
    );
  const leads = () => [lead(at('/'), edit), lead(at('/'), other)];

  it('keeps the screen and steps the first share found, whichever share walks first', async () => {
    const loads = { '/': 'home', '/log': 'log' };
    const inOrder = await pass(app(), leads(), { loads });
    const backwards = await pass(app(), leads(), { loads, backwards: true });
    expect(backwards.offered).toEqual(inOrder.offered);
    // The second share reached the same sheet: one of it is offered, by the first share's press.
    const sheets = backwards.offered.filter((o) => o.open.some((p) => p.name === 'Sheet'));
    expect(sheets.map((o) => o.steps.at(-1))).toEqual([click(0, 'Edit')]);
  });

  it('walks a share again when an earlier one took the only way it went to a screen', async () => {
    const x = button('X');
    const y = button('Y');
    const nested = () =>
      fake(
        {
          home: { open: [], controls: [x, y] },
          first: { open: ['First'], controls: [button('More')] },
          second: { open: ['Second'], controls: [] },
        },
        { home: { X: 'first', Y: 'second' }, first: { More: 'second' } },
      );
    // The first share's three clicks leave one, so it opens First and goes no further.
    const deep = at(
      '/',
      [],
      [0, 1, 2].map(() => ({ scope: 'body', nth: 0, name: 'a' })),
    );
    const both = () => [lead(deep, x), lead(at('/'), x, y)];
    const inOrder = await pass(nested(), both());
    const backwards = await pass(nested(), both(), { backwards: true });
    expect(inOrder.offered.map((o) => o.open.at(-2)?.name)).toContain('Second');
    expect(backwards.offered).toEqual(inOrder.offered);
  });
});

describe('ownerPass, from a screen both see', () => {
  const edit = button('Edit');
  const app = () =>
    fake(
      {
        home: { open: [], controls: [button('About')] },
        'home+': { open: [], controls: [button('About'), edit] },
        sheet: { open: ['Edit'], controls: [button('More'), button('Close')] },
        more: { open: ['Edit', 'More'], controls: [] },
        closed: { open: [], controls: [button('About'), edit, button('Other')] },
      },
      { 'home+': { Edit: 'sheet', About: 'more' }, sheet: { More: 'more', Close: 'closed' } },
    );

  it('offers the screen as hers, and opens only what appeared, then all of what that opens', async () => {
    const f = app();
    const found = await pass(f, [lead(at('/'), edit)]);
    expect(found.offered).toEqual([
      { key: '/ › as:owner', route: '/', path: '/', open: [{ role: 'as', name: 'owner' }], steps: [SWITCH] },
      {
        key: '/ › dialog:Edit › as:owner',
        route: '/',
        path: '/',
        open: [
          { role: 'dialog', name: 'Edit' },
          { role: 'as', name: 'owner' },
        ],
        steps: [SWITCH, click(1, 'Edit')],
      },
      {
        key: '/ › dialog:Edit › dialog:More › as:owner',
        route: '/',
        path: '/',
        open: [
          { role: 'dialog', name: 'Edit' },
          { role: 'dialog', name: 'More' },
          { role: 'as', name: 'owner' },
        ],
        steps: [SWITCH, click(1, 'Edit'), click(0, 'More')],
      },
    ]);
    expect(f.log.pressed).not.toContain('sheet:Close');
    expect(f.log.pressed).not.toContain('home+:About');
    expect(found.skipped).toEqual([]);
  });

  it('presses nothing that saves, deletes or leaves, and nothing that is not a button', async () => {
    const names = ['Delete game', 'Sign out', 'Save', 'Approve', 'Generate', 'Find rulebook', 'Cancel', 'Back', 'Done'];
    const extra = [...names.map((n) => button(n)), link('Out', '')];
    const f = fake({ home: { open: [], controls: extra } });
    await pass(f, [lead(at('/'), ...extra)]);
    expect(f.log.pressed).toEqual([]);
  });

  it('records a mode for a press that opens no pop-up, and nothing for a pop-up that only closed', async () => {
    const f = fake(
      {
        home: { open: ['A'], controls: [button('Modes', { mode: true }), button('Shut', { mode: true })] },
        mode: { open: ['A'], controls: [], heading: 'editing' },
        shut: { open: [], controls: [] },
      },
      { home: { Modes: 'mode', Shut: 'shut' } },
    );
    const found = await pass(f, [lead(at('/', ['A']), button('Modes'), button('Shut'))]);
    expect(found.keys).toEqual(['/ › dialog:A › as:owner', '/ › dialog:A › mode:Modes › as:owner']);
  });

  it('shoots no screen for a press that only changes one, and does not load again after one that changes nothing', async () => {
    const f = fake(
      {
        home: { open: [], controls: [button('Noop'), button('Toggle'), button('Again')] },
        on: { open: [], controls: [] },
      },
      { home: { Toggle: 'on' } },
    );
    const found = await pass(f, [lead(at('/'), button('Noop'), button('Toggle'), button('Again'))]);
    expect(found.keys).toEqual(['/ › as:owner']);
    expect(f.log.pressed).toEqual(['home:Noop', 'home:Toggle', 'home:Again']);
  });

  it('takes a pop-up put in the place of another for new', async () => {
    const f = fake(
      { home: { open: ['A'], controls: [button('Swap')] }, swapped: { open: ['B'], controls: [] } },
      { home: { Swap: 'swapped' } },
    );
    const found = await pass(f, [lead(at('/', ['A']), button('Swap'))]);
    expect(found.keys).toEqual(['/ › dialog:A › as:owner', '/ › dialog:A › dialog:B › as:owner']);
  });

  it('walks a state once, however many buttons open it', async () => {
    const f = fake(
      {
        home: { open: [], controls: [button('One'), button('Two')] },
        sheet: { open: ['S'], controls: [button('In')] },
      },
      { home: { One: 'sheet', Two: 'sheet' } },
    );
    const found = await pass(f, [lead(at('/'), button('One'), button('Two'))]);
    expect(found.keys).toEqual(['/ › as:owner', '/ › dialog:S › as:owner']);
    expect(f.log.pressed.filter((p) => p === 'sheet:In')).toHaveLength(1);
  });

  it('takes a menu opened over a dialog of the same name for new', async () => {
    const f = fake(
      {
        home: { open: ['A'], controls: [button('More')] },
        menu: { open: ['A', 'A'], roles: ['dialog', 'menu'], controls: [] },
      },
      { home: { More: 'menu' } },
    );
    const found = await pass(f, [lead(at('/', ['A']), button('More'))]);
    expect(found.keys).toEqual(['/ › dialog:A › as:owner', '/ › dialog:A › menu:A › as:owner']);
  });

  it('walks one of the screens a picker names for its buttons', async () => {
    const f = fake(
      {
        home: { open: [], controls: [button('Azul'), button('Catan'), button('Help')] },
        azul: { open: ['Log a play of AZUL'], controls: [], heading: 'Scores for Azul' },
        root: { open: ['Log a play of Catan'], controls: [], heading: 'Scores for Catan' },
        help: { open: ['Help'], controls: [] },
      },
      { home: { Azul: 'azul', Catan: 'root', Help: 'help' } },
    );
    const found = await pass(f, [lead(at('/'), button('Azul'), button('Catan'), button('Help'))]);
    expect(found.keys).toEqual([
      '/ › as:owner',
      '/ › dialog:Log a play of AZUL › as:owner',
      '/ › dialog:Help › as:owner',
    ]);
  });

  it('stops at four clicks from a load, the visitor’s included and the switch not', async () => {
    const chain: Record<string, State> = { home: { open: [], controls: [button('Next')] } };
    const moves: Moves = { home: { Next: 's1' } };
    for (let i = 1; i <= 6; i++) {
      chain[`s${i}`] = { open: Array.from({ length: i }, (_, n) => `S${n + 1}`), controls: [button('Next')] };
      moves[`s${i}`] = { Next: `s${i + 1}` };
    }
    const visitor: Step = { scope: 'body', nth: 9, name: 'Earlier' };
    const found = await pass(fake(chain, moves), [lead(at('/', [], [visitor]), button('Next'))]);
    expect(found.offered.map((o) => o.steps.length)).toEqual([2, 3, 4, 5]);
  });

  describe('past four clicks', () => {
    // Two pop-ups under the visitor's click, so the last one is four clicks down.
    const chain = (deepest: Control[]) => {
      const states: Record<string, State> = { home: { open: [], controls: [button('Next')] } };
      const moves: Moves = { home: { Next: 's1' } };
      for (let i = 1; i <= 2; i++) {
        states[`s${i}`] = { open: Array.from({ length: i }, (_, n) => `S${n + 1}`), controls: [button('Next')] };
        moves[`s${i}`] = { Next: i < 2 ? `s${i + 1}` : 's3' };
      }
      states.s3 = { open: ['S1', 'S2', 'S3'], controls: deepest };
      return { states, moves };
    };
    const visitor: Step = { scope: 'body', nth: 9, name: 'Earlier' };
    const from = [lead(at('/', [], [visitor]), button('Next'))];

    it('presses an Edit button once more, and nothing else there or after it', async () => {
      const { states, moves } = chain([button('Help'), link('Away', '/away'), button('Edit', { mode: true })]);
      states.s4 = { open: states.s3.open, controls: [button('Edit more', { mode: true })] };
      moves.s3 = { Edit: 's4', Help: 's4' };
      moves.s4 = { 'Edit more': 's1' };
      const f = fake(states, moves);
      const found = await pass(f, from, { loads: { '/': 'home', '/away': 'home' }, visited: ['/'] });
      expect(found.keys.at(-1)).toBe('/ › dialog:S1 › dialog:S2 › dialog:S3 › mode:Edit › as:owner');
      expect(found.offered.map((o) => o.steps.length)).toEqual([2, 3, 4, 5, 6]);
      expect(f.log.pressed.filter((p) => p.startsWith('s3:') || p.startsWith('s4:'))).toEqual(['s3:Edit']);
      expect(found.loaded.some(([path]) => path === '/away')).toBe(false);
    });

    it('leaves a pop-up at the last tap for a shorter way, which walks it', async () => {
      const edit = button('Edit game', { mode: true });
      const { states, moves } = chain([edit]);
      states.home = { open: [], controls: [button('Next'), edit] };
      moves.home = { Next: 's1', 'Edit game': 'x' };
      states.far = { open: ['S1', 'S2', 'S3', 'X'], controls: [button('More')] };
      states.x = { open: ['X'], controls: [button('More')] };
      states.y = { open: ['X', 'Y'], controls: [] };
      moves.s3 = { 'Edit game': 'far' };
      moves.x = { More: 'y' };
      const found = await pass(fake(states, moves), [lead(at('/', [], [visitor]), button('Next'), edit)]);
      expect(found.keys.filter((k) => k.includes('dialog:X'))).toEqual([
        '/ › dialog:X › as:owner',
        '/ › dialog:X › dialog:Y › as:owner',
      ]);
    });

    it('presses the last tap after every shorter way, which walks all the mode opens', async () => {
      const edit = button('Edit', { mode: true });
      const { states, moves } = chain([edit]);
      states.sheet = { open: ['S3'], controls: [edit] };
      states.editing = { open: ['S3'], controls: [button('Pick')] };
      states.farEditing = { open: states.s3.open, controls: [button('Pick')] };
      states.picker = { open: ['S3', 'Picker'], controls: [] };
      moves.s3 = { Edit: 'farEditing' };
      moves.sheet = { Edit: 'editing' };
      moves.editing = { Pick: 'picker' };
      // The same sheet, one click from a load, led to after the long way there.
      const short = lead(at('/short', ['S3'], [visitor]), edit);
      const f = fake(states, moves);
      const found = await pass(f, [...from, { ...short, at: { ...short.at, route: '/' } }], {
        loads: { '/': 'home', '/short': 'sheet' },
      });
      expect(found.keys).toContain('/ › dialog:S3 › mode:Edit › dialog:Picker › as:owner');
    });

    it('does not load a screen again when it has no Edit button', async () => {
      const without = chain([button('Help')]);
      const found = await pass(fake(without.states, without.moves), from);
      // The lead's own screen and three pop-ups; the last is only reached, never loaded.
      expect(found.loaded).toHaveLength(3);
    });
  });

  it('opens two of the buttons that look alike and start alike there, and all of them on her own', async () => {
    const rows = ['Edit A', 'Edit B', 'Edit C', 'Log A'].map((n) => button(n));
    const own = ['Row A', 'Row B', 'Row C'].map((n) => button(n));
    const f = fake(
      { home: { open: [], controls: [...rows] }, sheet: { open: ['S'], controls: own } },
      { home: { 'Edit A': 'sheet' } },
    );
    await pass(f, [lead(at('/'), ...rows)]);
    expect([...new Set(f.log.pressed)]).toEqual([
      'home:Edit A',
      'sheet:Row A',
      'sheet:Row B',
      'sheet:Row C',
      'home:Edit B',
      'home:Log A',
    ]);
  });

  it('takes one lead for pop-ups that differ only in whose they are', async () => {
    const f = fake({ home: { open: [], controls: [] } });
    const found = await pass(f, [
      lead(at('/', ['Azul']), button('Edit AZUL'), button('Log'), button('Log')),
      lead(at('/', ['Root']), button('Log'), button('Edit root')),
      // Another button, another kind of pop-up, other controls, and another route's: each its own.
      lead(at('/', ['Help']), button('Edit HELP', { sig: 'square' })),
      lead(at('/', ['Menu'], [], 'menu'), button('Edit menu'), button('Log')),
      lead(at('/', ['New']), button('Pin'), button('Log')),
      lead(at('/x', ['Azul']), button('Edit azul'), button('Log')),
    ]);
    expect(found.keys).toEqual([
      '/ › dialog:Azul › as:owner',
      '/ › dialog:Help › as:owner',
      '/ › menu:Menu › as:owner',
      '/ › dialog:New › as:owner',
      '/x › dialog:Azul › as:owner',
    ]);
  });

  it('takes a panel, tab or step only for controls its page did not show', async () => {
    const f = fake({ home: { open: [], controls: [] } });
    const found = await pass(f, [
      lead(at('/'), button('Edit')),
      lead(at('/', ['One'], [], 'region'), button('Edit')),
      lead(at('/', ['Two'], [], 'tab'), button('Edit'), button('Pin')),
      lead(at('/', ['Three'], [], 'step'), button('Pin')),
      // A pop-up is its own screen, whatever its page showed.
      lead(at('/', ['Four']), button('Edit')),
    ]);
    expect(found.keys).toEqual(['/ › as:owner', '/ › tab:Two › as:owner', '/ › dialog:Four › as:owner']);
  });

  it('notes a control it could not press, and a screen it could not load, and goes on', async () => {
    const f = fake(
      { home: { open: [], controls: [button('Stuck'), button('Go')] }, sheet: { open: ['S'], controls: [] } },
      { home: { Go: 'sheet' } },
    );
    const found = await pass(f, [lead(at('/'), button('Stuck'), button('Go')), lead(at('/gone'), button('Go'))]);
    expect(found.skipped).toEqual([
      '/: "Stuck" as the owner: Error: not clickable',
      '/gone as the owner: Error: no page at /gone',
    ]);
    expect(found.keys).toContain('/ › dialog:S › as:owner');
  });
});

describe('ownerPass, loading no more than it must', () => {
  it('stays on a state while presses change nothing', async () => {
    const f = fake({ home: { open: [], controls: [button('One'), button('Two')] } });
    const found = await pass(f, [lead(at('/'), button('One'), button('Two'))]);
    expect(f.log.pressed).toEqual(['home:One', 'home:Two']);
    expect(found.loaded).toHaveLength(1);
  });

  it('counts no screen for a change inside the pop-up already open', async () => {
    const f = fake(
      {
        home: { open: ['S'], controls: [button('Count')] },
        more: { open: ['S'], controls: [button('Count'), button('Less')] },
      },
      { home: { Count: 'more' } },
    );
    const found = await pass(f, [lead(at('/', ['S']), button('Count'))]);
    expect(found.keys).toEqual(['/ › dialog:S › as:owner']);
  });

  it('keeps apart sheets with the same title on different routes', async () => {
    const f = fake(
      {
        home: { open: [], controls: [button('Edit')] },
        other: { open: [], controls: [button('Edit')] },
        sheet: { open: ['Edit details'], controls: [] },
      },
      { home: { Edit: 'sheet' }, other: { Edit: 'sheet' } },
    );
    const found = await pass(f, [lead(at('/'), button('Edit')), lead(at('/x'), button('Edit'))], {
      loads: { '/': 'home', '/x': 'other' },
      visited: ['/', '/x'],
    });
    expect(found.keys).toContain('/ › dialog:Edit details › as:owner');
    expect(found.keys).toContain('/x › dialog:Edit details › as:owner');
  });

  it('takes nothing out of a title for a button with no name', async () => {
    const f = fake(
      {
        home: { open: [], controls: [button(''), button('', { sig: 'art' })] },
        azul: { open: ['Azul'], controls: [], heading: 'Azul' },
        root: { open: ['Root'], controls: [], heading: 'Root' },
      },
      { home: { '': 'azul', '#1': 'root' } },
    );
    const found = await pass(f, [lead(at('/'), button(''), button('', { sig: 'art' }))]);
    expect(found.keys).toEqual(['/ › as:owner', '/ › dialog:Azul › as:owner', '/ › dialog:Root › as:owner']);
  });

  it('keeps apart the screens of buttons whose pop-ups start with their names', async () => {
    const f = fake(
      {
        home: { open: [], controls: [button('Add'), button('Edit')] },
        add: { open: ['Add player'], controls: [], heading: 'Add player' },
        edit: { open: ['Edit player'], controls: [], heading: 'Edit player' },
      },
      { home: { Add: 'add', Edit: 'edit' } },
    );
    const found = await pass(f, [lead(at('/'), button('Add'), button('Edit'))]);
    expect(found.keys).toHaveLength(3);
  });

  it('names a listed page of a route the visitor has, and the screens in it', async () => {
    const f = fake(
      {
        quiet: { open: [], controls: [] },
        'quiet+': { open: [], controls: [button('Edit')] },
        sheet: { open: ['S'], controls: [] },
      },
      { 'quiet+': { Edit: 'sheet' } },
    );
    const found = await pass(f, [], {
      loads: { '/games/draft': 'quiet' },
      visited: ['/games/draft'],
      paths: ['/games/draft'],
      route: () => '/games/:param',
    });
    expect(found.keys).toEqual([
      '/games/:param › page:draft › as:owner',
      '/games/:param › page:draft › dialog:S › as:owner',
    ]);
  });

  it('keeps a listed page’s sheet apart from the same one on its route’s other page', async () => {
    const f = fake(
      {
        home: { open: [], controls: [button('Edit')] },
        quiet: { open: [], controls: [] },
        'quiet+': { open: [], controls: [button('Edit')] },
        sheet: { open: ['Edit game'], controls: [] },
      },
      { home: { Edit: 'sheet' }, 'quiet+': { Edit: 'sheet' } },
    );
    const found = await pass(f, [lead({ ...at('/games/:param'), path: '/games/one' }, button('Edit'))], {
      loads: { '/games/one': 'home', '/games/draft': 'quiet' },
      visited: ['/games/one', '/games/draft'],
      paths: ['/games/draft'],
      route: () => '/games/:param',
    });
    expect(found.keys.filter((k) => k.includes('dialog:Edit game'))).toHaveLength(2);
  });

  it('counts a pop-up that takes another’s place as a new screen', async () => {
    const f = fake(
      { home: { open: ['A'], controls: [button('Next')] }, other: { open: ['B'], controls: [] } },
      { home: { Next: 'other' } },
    );
    const found = await pass(f, [lead(at('/', ['A']), button('Next'))]);
    expect(found.keys).toEqual(['/ › dialog:A › as:owner', '/ › dialog:A › dialog:B › as:owner']);
  });

  it('opens nothing on a listed page where nothing is hers', async () => {
    const f = fake({ home: { open: [], controls: [] }, quiet: { open: [], controls: [button('About')] } });
    const found = await pass(f, [], { loads: { '/quiet': 'quiet' }, visited: ['/quiet'], paths: ['/quiet'] });
    expect(found.keys).toEqual([]);
    expect(found.skipped).toEqual([]);
    expect(found.loaded).toEqual([['/quiet', []]]);
    expect(f.log.pushed).toEqual([]);
  });
});

describe('ownerPass, her own pages', () => {
  const states = {
    home: { open: [], controls: [] },
    plays: { open: [], controls: [button('Log'), link('Stats', '/stats')] },
    log: { open: ['Log'], controls: [link('Friends', '/friends')] },
    stats: { open: [], controls: [] },
    friends: { open: [], controls: [] },
    visited: { open: [], controls: [button('About')] },
    'visited+': { open: [], controls: [button('About'), button('Draft')] },
    draft: { open: ['Draft'], controls: [] },
    quiet: { open: [], controls: [button('About')] },
  };
  const moves = { plays: { Log: 'log' }, 'visited+': { Draft: 'draft' } };
  const loads = {
    '/': 'home',
    '/plays': 'plays',
    '/stats': 'stats',
    '/friends': 'friends',
    '/game': 'visited',
    '/quiet': 'quiet',
    '/linked': 'visited',
  };

  it('opens a link only her screens have, and the links those pages show', async () => {
    const found = await pass(fake(states, moves), [lead(at('/'), link('Plays', '/plays'))], { loads });
    expect(found.keys).toEqual([
      '/ › as:owner',
      '/plays › as:owner',
      '/plays › dialog:Log › as:owner',
      '/friends › as:owner',
      '/stats › as:owner',
    ]);
    expect(found.offered[1].steps).toEqual([SWITCH]);
  });

  it('switches a listed page the visitor has too, and opens what appeared on it', async () => {
    const f = fake(states, moves);
    const found = await pass(f, [lead(at('/'), link('Linked', '/linked'))], {
      loads,
      visited: ['/', '/game', '/quiet', '/linked'],
      paths: ['/game', '/quiet'],
    });
    // Nothing is hers on /quiet, and /linked is the visitor's page, which is not listed.
    expect(found.keys).toEqual(['/ › as:owner', '/game › as:owner', '/game › dialog:Draft › as:owner']);
    expect([...new Set(f.log.pressed)]).toEqual(['visited+:Draft']);
    expect(found.offered[1]).toMatchObject({ path: '/game', steps: [SWITCH] });
  });

  it('notes a page that will not load', async () => {
    const found = await pass(fake(states), [], { loads, paths: ['/nowhere'] });
    expect(found.skipped).toEqual(['/nowhere as the owner: Error: no page at /nowhere']);
    expect(found.offered).toEqual([]);
  });
});

describe('ownerPass, a share that walked before an earlier one was in', () => {
  const x = button('X');
  const y = button('Y');
  const loads = { '/': 'home', '/log': 'log' };

  it('is not walked again when it loses no screen', async () => {
    // Both reach the same sheet, the sheet under it and the same link.
    const f = fake(
      {
        home: { open: [], controls: [x, y] },
        sheet: { open: ['S'], controls: [link('Log', '/log'), button('More')] },
        more: { open: ['S', 'More'], controls: [link('Log', '/log')] },
        log: { open: [], controls: [] },
      },
      { home: { X: 'sheet', Y: 'sheet' }, sheet: { More: 'more' } },
    );
    const found = await pass(f, [lead(at('/'), x), lead(at('/'), y)], { loads, backwards: true });
    const firstLoads = found.loaded.filter(([path, steps]) => path === '/' && steps.length === 1);
    expect(firstLoads).toHaveLength(2);
  });

  const nested = () =>
    fake(
      {
        home: { open: [], controls: [x, y] },
        first: { open: ['First'], controls: [link('Log', '/log'), button('More')] },
        second: { open: ['Second'], controls: [] },
        log: { open: [], controls: [] },
      },
      { home: { X: 'first', Y: 'second' }, first: { More: 'second' } },
    );
  // Three clicks leave one, so it opens First and goes no further.
  const deep = at(
    '/',
    [],
    [0, 1, 2].map(() => ({ scope: 'body', nth: 0, name: 'a' })),
  );

  it('is walked again for a screen under one already in, beside a link there', async () => {
    const both = () => [lead(deep, x), lead(at('/'), x, y)];
    const inOrder = await pass(nested(), both(), { loads });
    const backwards = await pass(nested(), both(), { loads, backwards: true });
    expect(backwards.offered).toEqual(inOrder.offered);
  });

  it('is walked again once, though another share ends during that walk', async () => {
    const tasks: (() => Promise<void>)[] = [];
    let walks = 0;
    const f = nested();
    // Its own visitor step tells the second share's loads from the others'.
    const marked = at('/', [], [{ scope: 'body', nth: 0, name: 'marked' }]);
    await pass(f, [lead(deep, x), lead(marked, x, y), lead(at('/', ['Other']), button('Z'))], {
      loads,
      each: async (items, task) => {
        if (items.length < 3) {
          for (const item of items) await task(f.page, item);
          return;
        }
        tasks.push(...items.map((item) => () => task(f.page, item)));
        await tasks[1]();
        await tasks[0]();
      },
      // Two loads a walk: its first walk, then the one again.
      onLoad: async (_path, steps) => {
        if (steps.length === 2 && steps[0].name === 'marked' && ++walks === 3) await tasks[2]();
      },
    });
    expect(walks).toBe(4);
  });
});

describe('ownerPass, a hang', () => {
  const hung = () => Promise.reject(new Unsettled('hung'));

  it('fails on a screen that never settles as it loads', async () => {
    const f = fake({ home: { open: [], controls: [] } });
    await expect(pass(f, [lead(at('/'), button('Go'))], { onLoad: hung })).rejects.toThrow('hung');
  });

  it('fails on a press that never settles', async () => {
    const f = fake({ home: { open: [], controls: [button('Hangs')] } });
    await expect(pass(f, [lead(at('/'), button('Hangs'))])).rejects.toThrow('hung');
  });

  it('fails on a page of hers that never settles', async () => {
    const f = fake({ home: { open: [], controls: [] } });
    await expect(pass(f, [], { paths: ['/mine'], onLoad: hung })).rejects.toThrow('hung');
  });
});
