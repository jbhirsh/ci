import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runAsScript } from '../lib/test-script.ts';
import type { Api } from '../lib/comment.ts';

// Loaded afresh for each test, or Stryker would miss changes to its constants.
let limitOf: (typeof import('./stopped.ts'))['limitOf'];
let main: (typeof import('./stopped.ts'))['main'];
let stopFrom: (typeof import('./stopped.ts'))['stopFrom'];
beforeEach(async () => {
  vi.resetModules();
  ({ limitOf, main, stopFrom } = await import('./stopped.ts'));
});

const NOW = Date.UTC(2026, 10, 13, 22);
const SECONDS = NOW / 1000;
const YEAR = 366 * 24 * 60 * 60;
const FIVE = 1794616800;

const assistant = (info: unknown, type = 'assistant') => ({
  type,
  api_error_params: { rate_limit_info: info },
});
const event = (info: unknown, type = 'rate_limit_event') => ({ type, rate_limit_info: info });
const windows = (unifiedWindows: Record<string, unknown>, status = 'allowed') => event({ status, unifiedWindows });

describe('limitOf, on its edges', () => {
  it('takes a reset time from the first second of 2020 to a year past now, no other', () => {
    const at = (resetsAt: unknown) => limitOf([assistant({ rateLimitType: 'five_hour', resetsAt })], NOW).resets;
    expect(at(1_577_836_800)).toBe('2020-01-01 00:00 UTC');
    expect(at(1_577_836_799)).toBeNull();
    expect(at(SECONDS + YEAR)).toBe('2027-11-14 22:00 UTC');
    expect(at(SECONDS + YEAR + 1)).toBeNull();
    for (const bad of [Number.NaN, Infinity, -Infinity, '1794616800', null, undefined]) {
      expect(at(bad), String(bad)).toBeNull();
    }
  });

  it('reads a limit only from an assistant message, and a rate_limit_event only by its type', () => {
    const info = { rateLimitType: 'five_hour', resetsAt: FIVE };
    expect(limitOf([assistant(info, 'user')], NOW)).toEqual({ name: null, resets: null });
    expect(limitOf([event({ ...info, status: 'rejected' }, 'other')], NOW)).toEqual({
      name: null,
      resets: null,
    });
    expect(limitOf([event({ ...info, status: 'rejected' })], NOW).name).toBe('5-hour limit');
    // A limit that was only allowed, or warned about, is not the one that stopped it.
    expect(limitOf([event({ ...info, status: 'allowed' })], NOW)).toEqual({
      name: null,
      resets: null,
    });
  });

  it("keeps the limited message's limit over any event's, and ignores a message's odd info", () => {
    const rejected = event({ status: 'rejected', rateLimitType: 'seven_day', resetsAt: FIVE + 9 });
    const info = { rateLimitType: 'five_hour', resetsAt: FIVE };
    expect(limitOf([rejected, assistant(info)], NOW).name).toBe('5-hour limit');
    expect(limitOf([assistant('not an object'), rejected], NOW).name).toBe('weekly limit');
    expect(limitOf([assistant([info]), rejected], NOW).name).toBe('weekly limit');
  });

  it('reads a rejected event with no windows', () => {
    const info = { status: 'rejected', rateLimitType: 'five_hour', resetsAt: FIVE };
    expect(limitOf([event(info)], NOW).name).toBe('5-hour limit');
    expect(limitOf([event({ ...info, unifiedWindows: 'x' })], NOW).name).toBe('5-hour limit');
    expect(limitOf([event({ ...info, unifiedWindows: ['x'] })], NOW).name).toBe('5-hour limit');
  });

  describe('of two rejected limits', () => {
    const of = (first: unknown, second: unknown) =>
      limitOf(
        [
          windows({ five_hour: { status: 'rejected', resetsAt: first } }),
          windows({ seven_day: { status: 'rejected', resetsAt: second } }),
        ],
        NOW,
      ).name;
    it('takes the one that resets later, whichever came first', () => {
      expect(of(FIVE, FIVE + 100)).toBe('weekly limit');
      expect(of(FIVE + 100, FIVE)).toBe('5-hour limit');
    });
    it('takes the newer when they reset together', () => {
      expect(of(FIVE, FIVE)).toBe('weekly limit');
    });
    it('takes the one with a usable reset, and the newer when neither has', () => {
      for (const bad of ['x', null, undefined, Number.NaN, Infinity]) {
        expect(of(FIVE, bad), String(bad)).toBe('5-hour limit');
        expect(of(bad, FIVE), String(bad)).toBe('weekly limit');
        expect(of(bad, 'also bad'), String(bad)).toBe('weekly limit');
      }
    });
    it('ignores a window that was not rejected', () => {
      const result = limitOf(
        [
          windows({
            five_hour: { status: 'rejected', resetsAt: FIVE },
            seven_day: { status: 'allowed', resetsAt: FIVE + 100 },
            seven_day_opus: 'rejected',
          }),
        ],
        NOW,
      );
      expect(result.name).toBe('5-hour limit');
    });
  });
});

describe('stopFrom, on its edges', () => {
  it('knows no limit of an API credit stop, whatever the file holds', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'stopped-'));
    const file = path.join(dir, 'review.json');
    writeFileSync(file, JSON.stringify([assistant({ rateLimitType: 'five_hour', resetsAt: FIVE })]));
    const stop = (REVIEW_STOPPED: string) => stopFrom({ REVIEW_STOPPED, REVIEW_FILE: file }, NOW);
    expect(stop('credit')?.limit).toEqual({ name: null, resets: null });
    expect(stop('limit')?.limit.name).toBe('5-hour limit');
  });
});

describe('main, on its edges', () => {
  const run = (command: string | undefined, env: Record<string, string>) => {
    const lines: string[] = [];
    const summaries: string[] = [];
    const calls: string[] = [];
    const watched: Api = (method, route) => {
      calls.push(`${method} ${route}`);
      return method === 'GET' ? [] : null;
    };
    const code = main(
      command,
      { REPO: 'o/r', PR: '9', ...env },
      watched,
      { log: (l) => lines.push(l), summary: (m) => summaries.push(m) },
      NOW,
    );
    return { code, lines, summaries, calls };
  };

  it('says how it is used, and does nothing else, for a command it does not know', () => {
    for (const command of ['nope', undefined, '']) {
      const out = run(command, { REVIEW_STOPPED: 'limit' });
      expect(out.code).toBe(1);
      expect(out.lines).toEqual(['usage: stopped.ts report|clear']);
      expect(out.summaries).toEqual([]);
      expect(out.calls).toEqual([]);
    }
  });

  it('names the pass that stopped, the follow-up or the review', () => {
    const followup = run('report', { FOLLOWUP_STOPPED: 'credit' });
    expect(followup.lines[0]).toMatch(/^::error title=Claude Review stopped::The follow-up stopped: /);
    expect(followup.summaries[0]).toMatch(/^\*\*Claude Review stopped\.\*\* The follow-up stopped: /);
    const review = run('report', { REVIEW_STOPPED: 'credit' });
    expect(review.lines[0]).toMatch(/^::error title=Claude Review stopped::The review stopped: /);
  });

  it('keeps a warning to one line of at most 300 characters, whatever was thrown', () => {
    const fail = (thrown: unknown) => {
      const lines: string[] = [];
      const throwing: Api = () => {
        throw thrown;
      };
      main('clear', { REPO: 'o/r', PR: '9' }, throwing, { log: (l) => lines.push(l), summary: () => {} }, NOW);
      return lines[0];
    };
    const warning = "::warning::Claude Review: couldn't clear the stopped-review comment: ";
    expect(fail(new Error(`${'x'.repeat(400)}\nsecond`))).toBe(`${warning}${'x'.repeat(300)}`);
    expect(fail('plain\nstring')).toBe(`${warning}plain`);
    expect(fail(new Error(`${'y'.repeat(300)}`))).toBe(`${warning}${'y'.repeat(300)}`);
  });
});

describe('the command line', () => {
  afterEach(() => vi.restoreAllMocks());
  it('prints through console.log and exits with what main returns', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const file = new URL('./stopped.ts', import.meta.url).pathname;
    await runAsScript(file, ['bogus'], {});
    expect(log).toHaveBeenCalledWith('usage: stopped.ts report|clear');
    expect(exit).toHaveBeenCalledWith(1);
  });
});
