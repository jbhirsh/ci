import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { importOnly, runAsScript } from '../lib/test-script.ts';
import { judge, main } from './result.ts';

const init = { type: 'system', subtype: 'init' };
const run = (result: Record<string, unknown>) => [
  init,
  { type: 'assistant', message: { content: [] } },
  result,
];

describe('judge', () => {
  it('passes a successful result past the turn cap, which claude-code-action fails', () => {
    // What fog-and-frontier #304's follow-up gave: "Claude reported a
    // successful result after 125 turns, exceeding the configured maximum of 100".
    expect(
      judge(run({ type: 'result', subtype: 'success', is_error: false, num_turns: 125 })),
    ).toEqual({
      finished: true,
      why: 'the pass finished after 125 turns, past its turn cap or not',
    });
  });

  it('fails a run stopped at the cap, an error result, or no result', () => {
    expect(judge(run({ type: 'result', subtype: 'error_max_turns', num_turns: 100 }))).toEqual({
      finished: false,
      why: 'the pass ended with error_max_turns after 100 turns',
    });
    expect(judge(run({ type: 'result', subtype: 'success', is_error: true }))).toEqual({
      finished: false,
      why: 'the pass ended with success',
    });
    expect(judge([init]).finished).toBe(false);
    expect(judge({ type: 'result', subtype: 'success' }).finished).toBe(false);
  });

  it('goes by the last result', () => {
    const ok = { type: 'result', subtype: 'success', num_turns: 3 };
    expect(
      judge([...run(ok), { type: 'result', subtype: 'error_during_execution' }]).finished,
    ).toBe(false);
    expect(judge([null, 7, 'result', ...run(ok)]).finished).toBe(true);
    expect(judge([null, 7, 'result']).finished).toBe(false);
    // What follows the result is not a result, and doesn't replace it.
    expect(judge([...run(ok), { type: 'assistant', subtype: 'x' }]).finished).toBe(true);
  });
});

describe('main', () => {
  it('reads the execution file, and fails without a readable one', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'result-'));
    const file = path.join(dir, 'execution.json');
    writeFileSync(
      file,
      JSON.stringify(run({ type: 'result', subtype: 'success', num_turns: 201 })),
    );
    expect(main(file).finished).toBe(true);
    expect(main(undefined)).toEqual({ finished: false, why: 'no execution file' });
    writeFileSync(file, '{');
    expect(main(file)).toEqual({
      finished: false,
      why: `could not read the execution file ${file}`,
    });
  });
});

describe('the command line', () => {
  // Run in process, so Stryker sees its lines run (lib/test-script.ts).
  const script = path.join(import.meta.dirname, 'result.ts');
  afterEach(() => {
    vi.restoreAllMocks();
  });
  const execution = (result: Record<string, unknown>) => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'result-cli-')), 'execution.json');
    writeFileSync(file, JSON.stringify(run(result)));
    return file;
  };

  it('says how the pass ended, and exits 1 only when it did not finish', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    // Vitest refuses a real exit; this records it instead.
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    const done = execution({ type: 'result', subtype: 'success', num_turns: 4 });
    expect(await runAsScript(script, [done], {})).toBe(0);
    expect(log.mock.calls).toEqual([
      ['Claude Review: the pass finished after 4 turns, past its turn cap or not.'],
    ]);
    expect(exit).not.toHaveBeenCalled();

    log.mockClear();
    const capped = execution({ type: 'result', subtype: 'error_max_turns', num_turns: 9 });
    await runAsScript(script, [capped], {});
    expect(log.mock.calls).toEqual([
      ['Claude Review: the pass ended with error_max_turns after 9 turns.'],
    ]);
    expect(exit.mock.calls).toEqual([[1]]);
  });

  it('runs no command line when imported', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(await importOnly(script)).toBe(undefined);
    expect(log).not.toHaveBeenCalled();
  });
});
