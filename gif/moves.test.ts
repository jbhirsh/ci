// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STEP_MS, click, drag, glide, scroll, smoothstep, swipe, touchStep } from './moves.ts';
import type { TouchStep } from './moves.ts';

// jsdom's, which touchStep's tests run in (the repo's lint knows Node's globals).
const { document } = globalThis;

// The moves go by the clock, so the tests run them on a fake one: a loaded
// machine would otherwise stretch their steps, and what they send with them.
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

/**
 * Runs the fake clock until `move`, started on it, is done.
 */
async function play<T>(move: Promise<T>) {
  const [done] = await Promise.all([move, vi.runAllTimersAsync()]);
  return done;
}

describe('smoothstep', () => {
  it('eases from 0 to 1, holding either end', () => {
    expect(smoothstep(0)).toBe(0);
    expect(smoothstep(0.5)).toBe(0.5);
    expect(smoothstep(1)).toBe(1);
    expect(smoothstep(0.25)).toBeCloseTo(0.15625);
    expect(smoothstep(-1)).toBe(0);
    expect(smoothstep(2)).toBe(1);
  });
});

type Sent = { at: number; what: string; x?: number; y?: number };

// A page whose mouse notes what it's sent, and when, by the fake clock.
function fakePage() {
  const start = performance.now();
  const sent: Sent[] = [];
  const note = (what: string, x?: number, y?: number) => {
    sent.push({ at: performance.now() - start, what, x, y });
    return Promise.resolve();
  };
  const mouse = {
    move: (x: number, y: number) => note('move', x, y),
    down: () => note('down'),
    up: () => note('up'),
    wheel: (_dx: number, dy: number) => note('wheel', 0, dy),
  };
  // What it's asked to run in the page notes the touch step it runs: its
  // type and point.
  const evaluate = (fn: (step: TouchStep) => void, step: TouchStep) => {
    expect(fn).toBe(touchStep);
    return note(`touch ${step.type}`, step.at.x, step.at.y);
  };
  return { page: { mouse, evaluate }, sent };
}

const first = (sent: Sent[], what: string) => {
  const found = sent.find((s) => s.what === what);
  if (!found) throw new Error(`no ${what}`);
  return found;
};

describe('glide', () => {
  it('puts the pointer straight on the middle of a target the first time', async () => {
    const { page, sent } = fakePage();
    const target = {
      boundingBox: () => Promise.resolve({ x: 10, y: 20, width: 100, height: 40 }),
    };
    expect(await play(glide(page, target))).toEqual({ x: 60, y: 40 });
    expect(sent.every((s) => s.x === 60 && s.y === 40)).toBe(true);
  });

  it('then moves by the clock from where it was, easing in and out', async () => {
    const { page, sent } = fakePage();
    await glide(page, { x: 0, y: 0 }, 0);
    expect(sent).toHaveLength(1);
    expect(await play(glide(page, { x: 100, y: 50 }, 200))).toEqual({ x: 100, y: 50 });
    const moves = sent.slice(1);
    // About one move every STEP_MS for the time asked, not all at once.
    expect(STEP_MS).toBe(16);
    expect(moves.length).toBeGreaterThan(4);
    expect(moves[moves.length - 1].at - moves[0].at).toBeGreaterThanOrEqual(190);
    // Along the line, never back, and ending on the target.
    for (const m of moves) expect(m.y).toBeCloseTo(Number(m.x) / 2);
    const xs = moves.map((m) => Number(m.x));
    expect(xs).toEqual([...xs].sort((a, b) => a - b));
    expect(xs[0]).toBeLessThan(20);
    expect(moves[moves.length - 1]).toMatchObject({ x: 100, y: 50 });
    // The next one starts from there.
    await play(glide(page, { x: 100, y: 150 }, 50));
    expect(sent[moves.length + 1]).toMatchObject({ x: 100 });
    expect(sent[moves.length + 1].y).toBeLessThan(60);
  });

  it('says so when the target isn’t on the page', async () => {
    const { page } = fakePage();
    await expect(glide(page, { boundingBox: () => Promise.resolve(null) })).rejects.toThrow(
      'glide: the target has no box',
    );
  });
});

describe('click', () => {
  it('glides there, pauses, and holds the button long enough to be seen', async () => {
    const { page, sent } = fakePage();
    await glide(page, { x: 0, y: 0 }, 0);
    expect(await play(click(page, { x: 30, y: 40 }, { ms: 50 }))).toEqual({ x: 30, y: 40 });
    const down = first(sent, 'down');
    const up = first(sent, 'up');
    const lastMove = sent.filter((s) => s.what === 'move').at(-1);
    expect(lastMove).toMatchObject({ x: 30, y: 40 });
    expect(down.at - Number(lastMove?.at)).toBeGreaterThanOrEqual(140);
    expect(up.at - down.at).toBeGreaterThanOrEqual(190);
    expect(sent.indexOf(up)).toBe(sent.length - 1);
  });

  it('takes how long to hold', async () => {
    const { page, sent } = fakePage();
    await play(click(page, { x: 1, y: 1 }, { holdMs: 0 }));
    expect(first(sent, 'up').at - first(sent, 'down').at).toBeLessThan(100);
  });
});

describe('drag', () => {
  it('presses at one point, moves by the clock to the other, and lets go there', async () => {
    const { page, sent } = fakePage();
    await play(drag(page, { x: 0, y: 0 }, { x: 200, y: 0 }, 150));
    const what = sent.map((s) => s.what);
    const down = what.indexOf('down');
    const up = what.indexOf('up');
    expect(sent[down - 1]).toMatchObject({ x: 0, y: 0 });
    expect(up).toBe(sent.length - 1);
    const during = sent.slice(down + 1, up);
    expect(during.every((s) => s.what === 'move')).toBe(true);
    expect(during.length).toBeGreaterThan(3);
    expect(during[during.length - 1]).toMatchObject({ x: 200 });
    // A moment held at either end.
    expect(during[0].at - sent[down].at).toBeGreaterThanOrEqual(240);
    expect(sent[up].at - during[during.length - 1].at).toBeGreaterThanOrEqual(240);
  });
});

describe('scroll', () => {
  it('turns the wheel a little at a time, by the clock, to the whole distance', async () => {
    const { page, sent } = fakePage();
    await play(scroll(page, 300, 200));
    const turns = sent.map((s) => Number(s.y));
    expect(turns.length).toBeGreaterThan(4);
    expect(turns.every((dy) => dy > 0)).toBe(true);
    expect(turns.reduce((a, b) => a + b, 0)).toBe(300);
    expect(sent[sent.length - 1].at - sent[0].at).toBeGreaterThanOrEqual(150);
  });

  it('goes up too, and sends nothing while the eased distance hasn’t moved', async () => {
    const { page, sent } = fakePage();
    await play(scroll(page, -2, 100));
    expect(sent.map((s) => s.y)).toEqual([-1, -1]);
    await scroll(page, 0, 0);
    expect(sent).toHaveLength(2);
  });
});

describe('swipe', () => {
  it('glides to the start, touches down there, moves evenly by the clock, and lifts at the end', async () => {
    const { page, sent } = fakePage();
    await play(glide(page, { x: 300, y: 500 }, 0));
    await play(swipe(page, { x: 330, y: 500 }, { x: 70, y: 500 }, 160));
    const what = sent.map((s) => s.what);
    const down = what.indexOf('touch start');
    const up = what.indexOf('touch end');
    // The pointer brought to the start, then a pause there.
    expect(sent[down]).toMatchObject({ x: 330, y: 500 });
    expect(sent[down - 1]).toMatchObject({ what: 'move', x: 330, y: 500 });
    expect(sent[down].at - sent[down - 1].at).toBeGreaterThanOrEqual(150);
    expect(up).toBe(sent.length - 1);
    expect(sent[up]).toMatchObject({ x: 70, y: 500 });
    const during = sent.slice(down + 1, up);
    expect(during.every((s) => s.what === 'touch move' && s.y === 500)).toBe(true);
    expect(during.length).toBeGreaterThan(5);
    expect(during.at(-1)).toMatchObject({ x: 70 });
    expect(during.at(-1)?.at ?? 0).toBeGreaterThanOrEqual(during[0].at + 160);
    // An even pace, still moving at the last step (a flick), where an eased
    // move would be crawling: every step but the last covers about as much.
    const steps = during.slice(1).map((s, i) => (during[i].x ?? 0) - (s.x ?? 0));
    const full = steps.slice(0, -1);
    expect(Math.max(...full) - Math.min(...full)).toBeLessThan(2);
    expect(full.at(-1) ?? 0).toBeGreaterThan(20);
  });

  it('moves down and up as well as sideways, in a straight line', async () => {
    const { page, sent } = fakePage();
    await play(glide(page, { x: 100, y: 100 }, 0));
    await play(swipe(page, { x: 100, y: 100 }, { x: 100, y: 400 }, 160));
    const moves = sent.filter((s) => s.what === 'touch move');
    expect(moves.length).toBeGreaterThan(5);
    const ys = moves.map((m) => Number(m.y));
    expect(ys).toEqual([...ys].sort((a, b) => a - b));
    expect(ys[0]).toBeGreaterThanOrEqual(100);
    expect(ys.at(-1)).toBe(400);
  });

  it('starts the next move where it lifted', async () => {
    const { page, sent } = fakePage();
    await play(swipe(page, { x: 330, y: 500 }, { x: 70, y: 500 }, 100));
    await play(swipe(page, { x: 330, y: 500 }, { x: 70, y: 500 }, 100));
    expect(sent.filter((s) => s.what === 'touch end')).toHaveLength(2);
    const before = sent.length;
    await play(glide(page, { x: 200, y: 500 }, 100));
    expect(sent[before]).toMatchObject({ what: 'move' });
    expect(sent[before].x).toBeLessThan(200);
    expect(sent[before].x).toBeGreaterThanOrEqual(70);
  });
});

describe('touchStep', () => {
  // jsdom lays nothing out, so it has no elementFromPoint: each test says
  // what is under the finger.
  let under: EventTarget | null = null;
  beforeEach(() => {
    Object.defineProperty(document, 'elementFromPoint', {
      configurable: true,
      value: () => under,
    });
  });
  afterEach(() => {
    Reflect.deleteProperty(document, 'elementFromPoint');
  });

  it('sends a touch pointer event and a touch event to where the touch started, as a phone does', () => {
    const start = document.createElement('div');
    const elsewhere = document.createElement('div');
    document.body.append(start, elsewhere);
    const seen: {
      type: string;
      on: string;
      x?: number;
      touches?: number;
      changed?: number;
      pointerType?: string;
    }[] = [];
    let prevented = false;
    for (const type of [
      'pointerdown',
      'pointermove',
      'pointerup',
      'touchstart',
      'touchmove',
      'touchend',
    ]) {
      // On the element, as a swipe's listener is: a document's touch
      // listeners are passive, and can't claim a move.
      start.addEventListener(type, (event) => {
        const e = event as Event & {
          clientX?: number;
          pointerType?: string;
          touches?: { clientX: number }[];
          changedTouches?: { clientX: number; target: EventTarget }[];
        };
        const touch = e.touches?.[0] ?? e.changedTouches?.[0];
        seen.push({
          type,
          on: e.target === start ? 'start' : 'other',
          x: e.clientX ?? touch?.clientX,
          touches: e.touches?.length,
          changed: e.changedTouches?.length,
          pointerType: e.pointerType,
        });
        if (type === 'touchmove') {
          e.preventDefault();
          prevented = e.defaultPrevented;
        }
      });
    }
    under = start;
    try {
      touchStep({ type: 'start', at: { x: 330, y: 500 } });
      // Moved over another element, the touch stays with its first.
      under = elsewhere;
      touchStep({ type: 'move', at: { x: 200, y: 500 } });
      touchStep({ type: 'end', at: { x: 70, y: 500 } });
    } finally {
      start.remove();
      elsewhere.remove();
    }
    expect(seen).toEqual([
      {
        type: 'pointerdown',
        on: 'start',
        x: 330,
        touches: undefined,
        changed: undefined,
        pointerType: 'touch',
      },
      { type: 'touchstart', on: 'start', x: 330, touches: 1, changed: 1, pointerType: undefined },
      {
        type: 'pointermove',
        on: 'start',
        x: 200,
        touches: undefined,
        changed: undefined,
        pointerType: 'touch',
      },
      { type: 'touchmove', on: 'start', x: 200, touches: 1, changed: 1, pointerType: undefined },
      {
        type: 'pointerup',
        on: 'start',
        x: 70,
        touches: undefined,
        changed: undefined,
        pointerType: 'touch',
      },
      // Lifted: no touches down, the one lifted changed.
      { type: 'touchend', on: 'start', x: 70, touches: 0, changed: 1, pointerType: undefined },
    ]);
    // A move can be claimed, as a swipe that stops the page scrolling does.
    expect(prevented).toBe(true);
  });

  it('sends each event as a cancelable, composed one that bubbles, with the touch’s own pointer', () => {
    const el = document.createElement('div');
    document.body.append(el);
    vi.stubGlobal('scrollX', 30);
    vi.stubGlobal('scrollY', 70);
    const seen: Record<string, Record<string, unknown>> = {};
    const note = (event: Event) => {
      type Touches = { pageX: number; pageY: number }[];
      const e = event as Event & {
        pointerId?: number;
        isPrimary?: boolean;
        button?: number;
        buttons?: number;
        pressure?: number;
        touches?: Touches;
        changedTouches?: Touches;
        targetTouches?: Touches;
      };
      seen[e.type] = {
        // Heard on the document: it bubbled up there.
        bubbled: e.currentTarget === document,
        cancelable: e.cancelable,
        composed: e.composed,
        pointerId: e.pointerId,
        isPrimary: e.isPrimary,
        button: e.button,
        buttons: e.buttons,
        pressure: e.pressure,
        page: e.touches?.[0] ? [e.touches[0].pageX, e.touches[0].pageY] : undefined,
        changedPage: e.changedTouches?.[0]
          ? [e.changedTouches[0].pageX, e.changedTouches[0].pageY]
          : undefined,
        targetTouches: e.targetTouches?.length,
      };
    };
    const types = [
      'pointerdown',
      'pointermove',
      'pointerup',
      'touchstart',
      'touchmove',
      'touchend',
    ];
    for (const type of types) document.addEventListener(type, note);
    under = el;
    try {
      touchStep({ type: 'start', at: { x: 5, y: 6 } });
      touchStep({ type: 'move', at: { x: 7, y: 8 } });
      touchStep({ type: 'end', at: { x: 9, y: 10 } });
    } finally {
      for (const type of types) document.removeEventListener(type, note);
      el.remove();
      vi.unstubAllGlobals();
    }
    const pointer = {
      bubbled: true,
      cancelable: true,
      composed: true,
      pointerId: 2,
      isPrimary: true,
    };
    expect(seen.pointerdown).toMatchObject({ ...pointer, button: 0, buttons: 1, pressure: 0.5 });
    expect(seen.pointermove).toMatchObject({ ...pointer, button: -1, buttons: 1, pressure: 0.5 });
    expect(seen.pointerup).toMatchObject({ ...pointer, button: 0, buttons: 0, pressure: 0 });
    for (const type of ['touchstart', 'touchmove', 'touchend']) {
      expect(seen[type]).toMatchObject({ bubbled: true, cancelable: true, composed: true });
    }
    expect(seen.touchstart).toMatchObject({ page: [35, 76], targetTouches: 1 });
    expect(seen.touchmove).toMatchObject({ page: [37, 78], targetTouches: 1 });
    expect(seen.touchend).toMatchObject({ changedPage: [39, 80], targetTouches: 0 });
  });

  it('touches the page itself where nothing is under the finger, and does nothing for a touch never started', () => {
    const seen: string[] = [];
    const note = (e: Event) =>
      seen.push(`${e.type} ${e.target === document.documentElement ? 'root' : 'other'}`);
    document.addEventListener('touchstart', note);
    document.addEventListener('touchend', note);
    under = null;
    try {
      touchStep({ type: 'move', at: { x: 1, y: 1 } });
      touchStep({ type: 'start', at: { x: 1, y: 1 } });
      touchStep({ type: 'end', at: { x: 1, y: 1 } });
      touchStep({ type: 'end', at: { x: 1, y: 1 } });
    } finally {
      document.removeEventListener('touchstart', note);
      document.removeEventListener('touchend', note);
    }
    expect(seen).toEqual(['touchstart root', 'touchend root']);
  });
});
