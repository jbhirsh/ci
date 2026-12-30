// The owner's screens (ci#434). Synced beside crawl.ts, which calls it and replays its steps.
//
// The visitor crawl opens a screen, then `look` switches that page to the owner and notes what
// appeared. `ownerPass` opens only those controls and what they lead to. Each shot replays the steps.
//
// No timers decide: a click is read once the page is done (settle.ts) and the app says `settled`.

import { AS_OWNER, keyOf, pageName } from './keys.ts';
import type { Offered, Open, Page, Step } from './keys.ts';
import { HANDLED_LIMIT_MS, beforeClick, click, rethrowHang, settle } from './settle.ts';
import { must } from '../lib/must.ts';

/** How an app makes a page the owner's. */
export interface Owner {
  /**
   * turns the loaded visitor page into the owner's, without a reload: her session and sample data.
   * One page serves both, so the visitor's `prepare` has to undo it on the next load.
   */
  switch(page: Page): Promise<void>;
  /** the page and any open sheet have finished loading */
  settled(page: Page): Promise<void>;
  /** pages to open as the owner: sample records no visitor link leads to */
  paths?: readonly string[];
}

/** Clicks from a fresh load, the visitor's included. An Edit button's mode takes one more, at the end. */
const DEPTH = 4;
/** How many controls that look alike are opened on a screen both see. Her own screens open every one. */
const PER_LOOK = 2;
/** Never pressed. The app's faked server is the real guard. */
const NEVER = /\b(delete|remove|sign out|log out|discard|reset|clear|erase|save|approve|generate|regenerate|find)\b/i;
/** A button that changes a sheet without opening another. */
const EDIT = /^edit\b/i;
/** Leaves a sheet or a mode, so it shows nothing new. */
const LEAVES = /^(close|cancel|back|done|dismiss)\b/i;
/** What opens within a page rather than over it (panels.ts). */
const PARTS = new Set(['region', 'tab', 'step']);
/** The step that switches the page. */
const SWITCH: Step = { scope: 'body', nth: 0, name: 'owner', kind: 'switch' };

/** A control of the screen on top: its name, how it looks, and what clicking it can do. */
interface Control {
  name: string;
  /** its tag, role and pop-up, whatever its classes */
  kind: string;
  sig: string;
  /** a button, or anything that opens a pop-up or unfolds */
  presses: boolean;
  /** an Edit button or one that unfolds: what it shows is a screen even with no new pop-up */
  mode: boolean;
  /** a link's path on this origin */
  href: string;
}

interface Screen {
  /** the pop-ups that are open, the one on top last */
  open: Open[];
  controls: Control[];
  headings: string[];
  /** headings and control names, to tell whether a press changed anything */
  shape: string;
}

// Text, so it survives instrumentation. Each control is tagged with its place. The pop-up on top
// is drawn over its own middle, and may come first in the page.
const SCREEN = `(() => {
  const clean = (t) => (t || '').replace(/\\s+/g, ' ').trim();
  const shown = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
  };
  const onTop = (el) => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, Math.max(0, Math.min(r.top + r.height / 2, innerHeight - 2)));
    return hit !== null && el.contains(hit);
  };
  const nameOf = (el) => {
    const by = el.getAttribute('aria-labelledby');
    const byId = by ? by.split(/\\s+/).map((id) => document.getElementById(id)?.textContent ?? '').join(' ') : '';
    return clean(el.getAttribute('aria-label') || byId || el.querySelector('h1, h2, h3')?.textContent);
  };
  const popups = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')]
    .filter(shown)
    .sort((a, b) => Number(onTop(a)) - Number(onTop(b)));
  const root = popups[popups.length - 1] ?? document.body;
  for (const el of document.querySelectorAll('[data-crawl]')) el.removeAttribute('data-crawl');
  const controls = [...root.querySelectorAll('button, a[href], input, select, textarea, [aria-haspopup], [aria-expanded]')]
    .filter((el) => shown(el) && !el.disabled && !el.closest('[role="alertdialog"]'))
    .map((el, nth) => {
      el.setAttribute('data-crawl', String(nth));
      const name = clean(el.getAttribute('aria-label') || el.textContent).slice(0, 80);
      const popup = el.getAttribute('aria-haspopup');
      const url = el.tagName === 'A' ? new URL(el.href, location.href) : null;
      return {
        name,
        kind: [el.tagName, el.getAttribute('role'), popup].join('|'),
        sig: [el.tagName, el.getAttribute('role'), popup, el.className].join('|'),
        presses: el.tagName === 'BUTTON' || (popup !== null && popup !== 'false') || el.hasAttribute('aria-expanded'),
        mode: el.hasAttribute('aria-expanded') || ${EDIT}.test(name),
        href: url && url.origin === location.origin ? url.pathname : '',
      };
    });
  const headings = [...root.querySelectorAll('h1, h2, h3')].filter(shown).map((h) => clean(h.textContent));
  return {
    open: popups.map((el) => ({ role: el.getAttribute('role'), name: nameOf(el) })),
    controls,
    headings,
    shape: JSON.stringify([headings, controls.map((c) => c.name)]),
  };
})()`;

/** What tells one screen from the next, as the page computes it. */
const IDENTITY = `(() => { const s = ${SCREEN}; return JSON.stringify([s.open, s.shape]); })()`;

const screenNow = async (page: Page): Promise<Screen> => (await page.evaluate(SCREEN)) as Screen;

/** Switches the loaded page. A page only the owner has sent the visitor away, so it is opened again. */
export async function ownerSwitch(page: Page, path: string, owner: Owner): Promise<void> {
  await beforeClick(page);
  await owner.switch(page);
  const want = JSON.stringify(new URL(path, 'http://app.test').pathname);
  // In the app, without a reload, which would undo the switch.
  await page.evaluate(
    `location.pathname === ${want} || (history.pushState(null, '', ${want}), dispatchEvent(new PopStateEvent('popstate')))`,
  );
  await settle(page);
  await owner.settled(page);
}

/**
 * Where the step's control is now: its own place, or else the nearest of its name. A control that
 * arrives late moves the rest, so a place alone can land on "Approve". Throws for a gone one.
 */
const placeOf = (controls: readonly Control[], { nth, name }: Step): number => {
  if (controls[nth]?.name === name) return nth;
  const named = controls.flatMap((c, i) => (c.name === name ? [i] : []));
  if (named.length === 0) throw new Error(`"${name}" is not on the screen`);
  return must(named.sort((a, b) => Math.abs(a - nth) - Math.abs(b - nth))[0]);
};

/**
 * Clicks the step's control on the screen on top. False when nothing changed.
 *
 * A `known` change is waited for: a lazy sheet's code can run after the page looks settled.
 */
export async function press(page: Page, step: Step, owner: Owner, known = false): Promise<boolean> {
  await beforeClick(page);
  // Kept in the page, so it is compared there and no value is built into code.
  await page.evaluate(`(window.__before = ${IDENTITY})`);
  const nth = placeOf((await screenNow(page)).controls, step);
  await click(page.locator(`[data-crawl="${nth}"]`).nth(0), known ? HANDLED_LIMIT_MS : undefined);
  await settle(page);
  const changed = `${IDENTITY} !== window.__before`;
  if (!(await page.evaluate(changed))) {
    if (!known) return false;
    // Past the limit, the look below says nothing changed.
    await page.waitForFunction(changed, undefined, { timeout: HANDLED_LIMIT_MS }).catch(() => undefined);
    await settle(page);
    if (!(await page.evaluate(changed))) return false;
  }
  await owner.settled(page);
  return true;
}

/** What the switch showed on one visitor screen. */
export interface Lead {
  /** the visitor screen */
  at: Offered;
  /** the controls only the owner has there */
  extra: Control[];
}

/** One control among a screen's: an owner's may share a visitor's name, so its kind counts too. */
const idOf = (c: Control): string => JSON.stringify([c.name, c.kind]);

/** Switches the open screen to the owner's, and gives the controls only she has there. */
async function switchFor(page: Page, path: string, owner: Owner): Promise<Control[]> {
  // What is still loading is the visitor's, not hers.
  await owner.settled(page);
  const theirs = new Map<string, number>();
  for (const c of (await screenNow(page)).controls) theirs.set(idOf(c), (theirs.get(idOf(c)) ?? 0) + 1);
  await ownerSwitch(page, path, owner);
  return (await screenNow(page)).controls.filter((c) => {
    const left = theirs.get(idOf(c)) ?? 0;
    theirs.set(idOf(c), left - 1);
    return left <= 0;
  });
}

/** Switches the visitor's open screen to the owner's. Returns what appeared, if anything did. */
export async function look(page: Page, at: Offered, owner: Owner): Promise<Lead | undefined> {
  const extra = await switchFor(page, at.path, owner);
  return extra.length > 0 ? { at, extra } : undefined;
}

/**
 * Which leads show the same thing: a route's pop-ups with the same new controls. A pop-up's own name
 * is taken out of theirs, so one game stands for all.
 */
const variantOf = ({ at, extra }: Lead): string => {
  const plain = (name: string) =>
    at.open.reduce((n, o) => (o.name ? n.replaceAll(o.name.toLowerCase(), '') : n), name.toLowerCase());
  return JSON.stringify([
    at.route,
    at.open.map((o) => o.role),
    [...new Set(extra.map((c) => `${plain(c.name)}|${c.sig}`))].sort(),
  ]);
};

/** What the pass takes from crawl.ts. */
export interface OwnerCore {
  /** runs `task` on every item, one at a time on each of the crawl's pages */
  each<T>(items: readonly T[], task: (page: Page, item: T) => Promise<void>): Promise<unknown>;
  /** puts a fresh load of the path on `page` where `steps` lead */
  replayTo(path: string, steps: Step[], page: Page): Promise<void>;
  /** records an offered state; one whose key is known is dropped */
  add(o: Offered): void;
  skipped: string[];
  /** the route pattern of a path, and whether the visitor's crawl has it */
  routeOf(path: string): { route: string; visited: boolean };
}

/** What one share of the pass found, in the order it found it, kept until every earlier share is in. */
type Find =
  | { link: string }
  | { skip: string }
  /** a screen of hers and what it opens; `identity` is what tells it from the other screens walked */
  /** `tail` is its state when it has a last tap left */
  | { offered: Offered; identity?: string; finds: Find[]; tail?: At };

/** A state of the owner's, before her mark. */
interface At {
  route: string;
  path: string;
  open: Open[];
  steps: Step[];
}

const offeredOf = ({ route, path, open, steps }: At): Offered => {
  const marked = [...open, AS_OWNER];
  return { key: keyOf(route, marked), route, path, open: marked, steps };
};

const clicksIn = (steps: readonly Step[]): number => steps.filter((s) => s.kind !== 'switch').length;

/** A screen `DEPTH` clicks down with an Edit button to press, which is the one press it gets. */
const hasLastTap = (at: At, { controls }: Screen): boolean =>
  clicksIn(at.steps) === DEPTH && controls.some((c) => c.presses && EDIT.test(c.name) && !NEVER.test(c.name));

/** Whether a press of this control is wanted. At the last depth only an edit is. */
function pressable(c: Control, { last, wants }: { last: boolean; wants: (c: Control) => boolean }): boolean {
  if (last && !EDIT.test(c.name)) return false;
  return Boolean(c.presses) && !NEVER.test(c.name) && !LEAVES.test(c.name) && wants(c);
}

/**
 * Opens what the leads found, then the owner's own pages, on every page at once. Finds are taken in
 * as one page would, so more pages offer the same screens by the same steps.
 */
export async function ownerPass(core: OwnerCore, owner: Owner, leads: readonly Lead[]): Promise<void> {
  /** screens already walked, by route, pop-up, headings and mode */
  const done = new Set<string>();
  const links = new Set<string>(owner.paths);
  for (const { extra } of leads) for (const c of extra) if (c.href) links.add(c.href);
  const failed = (what: string, error: unknown): Find => ({ skip: `${what}: ${String(error).split('\n')[0]}` });
  /** the screens with a last tap left, pressed once every other screen is in */
  const tails: At[] = [];

  const commit = (finds: readonly Find[]): void => {
    for (const find of finds) {
      if ('link' in find) links.add(find.link);
      else if ('skip' in find) core.skipped.push(find.skip);
      else {
        // An earlier share walked this screen: its own way there, and what it opened, stand.
        if (find.identity !== undefined) {
          if (done.has(find.identity)) continue;
          done.add(find.identity);
        }
        core.add(find.offered);
        if (find.tail) tails.push(find.tail);
        commit(find.finds);
      }
    }
  };

  /**
   * Whether taking a share's finds in would lose a screen. A share skips a screen it has walked, even
   * under one an earlier share got to first, which drops it. One page would not have walked it there.
   */
  const hides = (finds: readonly Find[]): boolean => {
    // A share walks each screen once, so only earlier shares' screens can be above a new one.
    const anyNew = (below: readonly Find[]): boolean =>
      below.some((f) => 'offered' in f && (f.identity === undefined || !done.has(f.identity) || anyNew(f.finds)));
    const under = (below: readonly Find[]): boolean =>
      below.some(
        (f) => 'offered' in f && (f.identity !== undefined && done.has(f.identity) ? anyNew(f.finds) : under(f.finds)),
      );
    return under(finds);
  };

  /** Runs `task` on every item, and takes each one's finds in as soon as all before it are in. */
  const share = async <T>(items: readonly T[], task: (page: Page, item: T) => Promise<Find[]>): Promise<void> => {
    const ended = new Map<number, Find[]>();
    let next = 0;
    await core.each([...items.entries()], async (page, [i, item]) => {
      ended.set(i, await task(page, item));
      // Deleted before the wait, so no other page takes this share in, or any after it.
      for (let due = ended.get(next); due; due = ended.get(next)) {
        ended.delete(next);
        // Walked again, with every earlier share in, where it would lose a screen.
        commit(hides(due) ? await task(page, must(items[next])) : due);
        next++;
      }
    });
  };

  /**
   * The screen a press led to, or undefined when it is none to shoot. That takes a new pop-up, or a
   * mode. The last tap takes a mode only, as a pop-up there would not be walked.
   */
  const reached = (
    at: At,
    step: Step,
    { before, now }: { before: Screen; now: Screen },
    mode: boolean,
    walked: Set<string>,
  ): { next: At; identity: string } | undefined => {
    const fresh = now.open.filter((o) => !before.open.some((b) => b.role === o.role && b.name === o.name));
    // A pop-up that only closed shows the screen under it.
    if (fresh.length === 0 && (!mode || now.open.length < before.open.length)) return undefined;
    if (fresh.length > 0 && clicksIn(at.steps) === DEPTH) return undefined;
    const added = fresh.length > 0 ? fresh : [{ role: 'mode', name: step.name }];
    // A pop-up named for its button (a game in a picker) is one screen for them all.
    const pressed = step.name.toLowerCase();
    const plain = (name: string) => {
      const lower = name.toLowerCase();
      // Only at the end: a picker's sheet ends in its button's name, a verb button's starts with it.
      // A button with no name (a cover picture) is taken out of nothing.
      const cut = pressed && lower.length > pressed.length && lower.endsWith(pressed);
      return cut ? lower.slice(0, -pressed.length) : lower;
    };
    // By route too: two pages can each have their own "Edit details", or a menu with no name. A
    // listed page shows its own state, so it goes by its path.
    const identity = JSON.stringify([
      owner.paths?.includes(at.path) ? at.path : at.route,
      now.open.map((o) => [o.role, plain(o.name)]).at(-1),
      now.headings.map(plain),
      fresh.length > 0 ? '' : step.name,
    ]);
    if (done.has(identity) || walked.has(identity)) return undefined;
    walked.add(identity);
    return { next: { ...at, open: [...at.open, ...added], steps: [...at.steps, step] }, identity };
  };

  type Pressed = { moved: boolean; now: Screen; found: ReturnType<typeof reached> };

  /** Presses one control from the state `at`: what it reached, and whether the page has left the state. */
  const pressFrom = async (
    page: Page,
    at: At,
    { step, c, walked, moved }: { step: Step; c: Control; walked: Set<string>; moved: boolean },
  ): Promise<Pressed> => {
    if (moved) await core.replayTo(at.path, at.steps, page);
    // A load tags the controls afresh.
    const before = await screenNow(page);
    if (!(await press(page, step, owner))) return { moved: false, now: before, found: undefined };
    const now = await screenNow(page);
    return { moved: true, now, found: reached(at, step, { before, now }, c.mode, walked) };
  };

  /** What a press reached, walked on from: what a press of hers opened is hers, every control. */
  const opened = async (
    page: Page,
    walked: Set<string>,
    { found: { next, identity }, now }: { found: NonNullable<Pressed['found']>; now: Screen },
  ): Promise<Find> => {
    // Its last tap waits (`tails`): made now, it would stop a shorter way from walking that mode.
    const below = clicksIn(next.steps) < DEPTH ? await explore(page, walked, next, () => true, false) : [];
    const tail = hasLastTap(next, now) ? next : undefined;
    return { offered: offeredOf(next), identity, finds: below, tail };
  };

  /**
   * Presses the controls `wants` picks on a state, and walks on from each new one. `walked` is the
   * screens this share has walked itself, beside those earlier shares have.
   */
  const explore = async (
    page: Page,
    walked: Set<string>,
    at: At,
    wants: (c: Control) => boolean,
    capped: boolean,
  ): Promise<Find[]> => {
    const last = clicksIn(at.steps) === DEPTH;
    let here: Screen;
    try {
      await core.replayTo(at.path, at.steps, page);
      here = await screenNow(page);
    } catch (error) {
      rethrowHang(error);
      return [failed(`${at.route} as the owner`, error)];
    }
    const finds: Find[] = [];
    /** whether the page has left the state, so it must be loaded again */
    let moved = false;
    const looks = new Map<string, number>();
    for (const [nth, c] of here.controls.entries()) {
      if (c.href && !capped && !last) finds.push({ link: c.href });
      if (!pressable(c, { last, wants })) continue;
      // Rows' buttons look alike and start alike: a pencil is not a log button.
      const look = `${c.sig}|${c.name.split(' ')[0]}`;
      const same = looks.get(look) ?? 0;
      looks.set(look, same + 1);
      if (capped && same >= PER_LOOK) continue;
      const step: Step = { scope: 'body', nth, name: c.name, kind: 'owner' };
      let pressed: Pressed;
      try {
        pressed = await pressFrom(page, at, { step, c, walked, moved });
      } catch (error) {
        rethrowHang(error);
        finds.push(failed(`${at.route}: "${c.name}" as the owner`, error));
        moved = true;
        continue;
      }
      moved = pressed.moved;
      const { found, now } = pressed;
      if (!found) continue;
      finds.push(await opened(page, walked, { found, now }));
    }
    return finds;
  };

  const hers = (extra: readonly Control[]) => {
    const ids = new Set(extra.map(idOf));
    return (c: Control) => ids.has(idOf(c));
  };

  // The screens both see, as she sees them.
  const variants = new Set<string>();
  /** per route, the new controls already offered */
  const shown = new Map<string, Set<string>>();
  const distinct = leads.filter((lead) => {
    const seen = shown.get(lead.at.route) ?? new Set<string>();
    shown.set(lead.at.route, seen);
    // A panel, tab or step is part of its page: it counts only for controls the page did not show.
    const part = lead.at.open.some((o) => PARTS.has(o.role));
    if (part && lead.extra.every((c) => seen.has(idOf(c)))) return false;
    for (const c of lead.extra) seen.add(idOf(c));
    const same = variantOf(lead);
    if (variants.has(same)) return false;
    variants.add(same);
    return true;
  });
  await share(distinct, async (page, lead) => {
    const state: At = { ...lead.at, steps: [...lead.at.steps, SWITCH] };
    return [{ offered: offeredOf(state), finds: await explore(page, new Set(), state, hers(lead.extra), true) }];
  });

  /** One of her own pages, and what it opens. */
  const ownPage = async (page: Page, path: string): Promise<Find[]> => {
    const { route, visited } = core.routeOf(path);
    // A page the visitor has too is walked above, unless the app lists it.
    if (visited && !owner.paths?.includes(path)) return [];
    // The visitor's own page of this route has the plain key, so this one is named for its parameters.
    const name = visited ? pageName(route, path) : '';
    const state: At = { route, path, open: name ? [{ role: 'page', name }] : [], steps: [SWITCH] };
    try {
      let wants: (c: Control) => boolean = () => true;
      if (visited) {
        // A listed page: what is hers on it is found as on any other, by switching it.
        await core.replayTo(path, [], page);
        const extra = await switchFor(page, path, owner);
        if (extra.length === 0) return [];
        wants = hers(extra);
      } else await core.replayTo(path, state.steps, page);
      return [{ offered: offeredOf(state), finds: await explore(page, new Set(), state, wants, visited) }];
    } catch (error) {
      rethrowHang(error);
      return [failed(`${path} as the owner`, error)];
    }
  };
  // Her own pages: the app's list, and links only her screens show. In rounds, as one finds more.
  for (let from = 0; from < links.size;) {
    const round = [...links].slice(from);
    from = links.size;
    await share(round, ownPage);
  }
  // Last, so a mode only a fifth tap reaches is added and no screen found above is lost.
  await share(tails, (page, at) => explore(page, new Set(), at, () => true, false));
}
