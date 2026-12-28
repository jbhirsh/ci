// cli.ts's command line, as `npm run gif` runs it: calls main, turns failure
// into message and exit 1; imported, runs nothing.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { runEntry } from './cli.ts';

// A stand-in for cli.ts's main, so only the entry's own lines run.
const main = vi.fn();

afterEach(() => {
  process.exitCode = undefined;
  vi.restoreAllMocks();
  main.mockReset();
});

describe('cli.ts as a script', () => {
  it('hands main the arguments after the script, and says why it failed', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    main.mockRejectedValueOnce(new Error('no button', { cause: new Error('timed out') }));
    await runEntry(process.argv.slice(2), main);
    expect(process.exitCode).toBe(1);
    expect(main).toHaveBeenCalledWith(process.argv.slice(2));
    expect(error.mock.calls).toEqual([['no button'], ['timed out']]);
  });

  it('prints a failure that is no Error as it is', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    main.mockRejectedValueOnce('stopped');
    await runEntry([], main);
    expect(process.exitCode).toBe(1);
    expect(error.mock.calls).toEqual([['stopped']]);
  });

  it('prints the message alone for an Error with no cause', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    main.mockRejectedValueOnce(new Error('no button'));
    await runEntry([], main);
    expect(process.exitCode).toBe(1);
    expect(error.mock.calls).toEqual([['no button']]);
  });

  it('leaves the exit code alone when main succeeds', async () => {
    main.mockResolvedValueOnce(undefined);
    await runEntry(['flow.ts'], main);
    expect(process.exitCode).toBeUndefined();
  });
});
