// The PR description's runs under GitHub's concurrency. One run of a group works, one waits, and
// a newer one replaces the waiting one. The group is read from the workflow and evaluated. Then
// every order of events and finishes is tried.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

type Concurrency = { group: string; 'cancel-in-progress': boolean | string; queue?: string };

const ACTIONS = ['synchronize', 'edited', 'auto_merge_enabled'] as const;
type Action = (typeof ACTIONS)[number] | 'opened' | 'closed';
type Event = { at: number; action: Action; head: number };

function workflow(file: string) {
  const read = parse(readFileSync(path.join(import.meta.dirname, file), 'utf8')) as {
    concurrency: Concurrency;
    jobs: Record<string, { concurrency?: Concurrency }>;
  };
  const named = new Map<Action, string>();
  const evaluate = (action: Action) =>
    read.concurrency.group.replace(/\$\{\{([\s\S]*?)\}\}/g, (_, expression: string) =>
      String(
        runInNewContext(expression, {
          github: { repository: 'o/app', event: { action, pull_request: { number: 3 } } },
        }),
      ),
    );
  // Kept by action, as thousands of histories ask.
  const group = (action: Action) => {
    const name = named.get(action) ?? evaluate(action);
    named.set(action, name);
    return name;
  };
  const said = new Map<string, boolean>();
  const cancels = (action: Action, attempt = 1) => {
    const key = `${action} ${attempt}`;
    const known =
      said.get(key) ??
      Boolean(
        runInNewContext(String(read.concurrency['cancel-in-progress']).replace(/^\$\{\{|\}\}$/g, ''), {
          github: { run_attempt: attempt, event: { action } },
        }),
      );
    said.set(key, known);
    return known;
  };
  return { ...read, group, cancels };
}

/** Every history of `length` events, each a push (a new head) or an edit of the same head. */
function histories(length: number): Event[][] {
  if (length === 0) return [[]];
  return histories(length - 1).flatMap((before) =>
    ACTIONS.map((action) => {
      const head = (before.at(-1)?.head ?? 0) + (action === 'synchronize' ? 1 : 0);
      return [...before, { at: before.length, action, head }];
    }),
  );
}

type Ran = { event: Event; startedAfter: number };

/**
 * Plays a history through the workflow's group. Bit n of `finishes` lets the running run
 * finish before event n+1 arrives. So each order of events and finishes is one call.
 */
function play(events: Event[], finishes: number, { group, cancels }: ReturnType<typeof workflow>) {
  const running = new Map<string, Event>();
  const waiting = new Map<string, Event>();
  const ran: Ran[] = [];
  const start = (name: string, event: Event, after: number) => {
    running.set(name, event);
    ran.push({ event, startedAfter: after });
  };
  const finish = (after: number) => {
    for (const name of [...running.keys()]) {
      running.delete(name);
      const next = waiting.get(name);
      waiting.delete(name);
      if (next) start(name, next, after);
    }
  };
  for (const event of events) {
    const name = group(event.action);
    if (cancels(event.action)) waiting.delete(name);
    if (!running.has(name) || cancels(event.action)) start(name, event, event.at);
    else {
      waiting.set(name, event);
    }
    if (finishes & (1 << event.at)) finish(event.at);
  }
  while (running.size > 0) finish(events.length - 1);
  return { ran };
}

const all = histories(5).flatMap((events) => Array.from({ length: 1 << 5 }, (_, finishes) => ({ events, finishes })));

describe.each(['./callers/pr-description.yml', '../.github/workflows/pr-description.yml'])('%s', (file) => {
  const read = workflow(file);

  it('holds no queue, so a replaced run takes no runner', () => {
    expect(read.concurrency.queue).toBeUndefined();
  });

  it("cancels the working run on a push, never on an edit or a re-run of an old push's", () => {
    expect(read.cancels('synchronize')).toBe(true);
    expect([read.cancels('edited'), read.cancels('auto_merge_enabled'), read.cancels('synchronize', 2)]).toEqual([
      false,
      false,
      false,
    ]);
  });

  // One group for both jobs: two runs at once would write the description over each other.
  it('gives no job a group of its own', () => {
    expect(Object.values(read.jobs).map((job) => job.concurrency)).toEqual([undefined, undefined]);
  });

  // Each event carries the description as it then was, a tick included.
  it('runs the newest event last, so no tick or edit is missed and no head is left canceled', () => {
    const wrong = all.filter(({ events, finishes }) => {
      const { ran } = play(events, finishes, read);
      const order = ran.map((r) => r.event.at);
      return order.at(-1) !== events.length - 1 || order.some((at, i) => i > 0 && at <= order[i - 1]!);
    });
    expect(wrong).toEqual([]);
  });

  it('starts a run after every event, so the live description is filled after each', () => {
    const wrong = all.filter(({ events, finishes }) => {
      const { ran } = play(events, finishes, read);
      return events.some((event) => !ran.some((r) => r.startedAfter >= event.at));
    });
    expect(wrong).toEqual([]);
  });

  it('gives a close its own turn', () => {
    expect(read.group('closed')).not.toBe(read.group('edited'));
  });
});
