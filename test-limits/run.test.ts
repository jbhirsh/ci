import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { complaint, main, type Runner, runTimed } from './run.ts';

const file = path.join(tmpdir(), 'run.test.ts');
writeFileSync(file, ['// slow-test: why', "it('a', () => {});", "it('b', () => {});"].join('\n'));
const timed = (line: number, ms: number) => ({ file, line, name: `t | ${line}`, ms });
const passed = (...tests: ReturnType<typeof timed>[]) => ({ status: 0, times: { tests, hooks: [] } });

function runs(...results: ReturnType<Runner>[]) {
  const commands: string[] = [];
  const run: Runner = (command) => {
    commands.push(command.join(' '));
    return results[commands.length - 1];
  };
  const log = vi.fn();
  return { commands, run, log, said: () => log.mock.calls.flat().join('\n') };
}

describe('main', () => {
  it('passes fast tests in one run', () => {
    const r = runs(passed(timed(3, 10)));
    expect(main('cmd', r.run, r.log)).toBe(0);
    expect(r.commands).toEqual(['cmd']);
  });

  it('gives back a failing run’s status, and runs nothing again', () => {
    const r = runs({ status: 3, times: null });
    expect(main('cmd', r.run, r.log)).toBe(3);
    expect(r.commands).toHaveLength(1);
  });

  it('fails when nothing was timed', () => {
    for (const times of [null, { tests: [], hooks: [] }]) {
      const r = runs({ status: 0, times });
      expect(main('cmd', r.run, r.log)).toBe(1);
      expect(r.said()).toContain('no test was timed');
    }
  });

  it('times a slow test again alone, and passes one that is fast then', () => {
    const r = runs(passed(timed(3, 200)), passed(timed(3, 20)));
    expect(main('cmd', r.run, r.log)).toBe(0);
    expect(r.commands[1]).toContain('--no-file-parallelism --coverage.enabled=false');
    expect(r.commands[1]).toContain('run.test.ts');
  });

  it('fails one that is slow both times, and says how to fix it', () => {
    const r = runs(passed(timed(3, 200)), passed(timed(3, 150)));
    expect(main('cmd', r.run, r.log)).toBe(1);
    expect(r.said()).toContain('took 150 ms; the limit is 100 ms.%0AMake it faster, or add');
  });

  it('fails when the second run fails', () => {
    for (const second of [
      { status: 2, times: null },
      { status: 0, times: null },
    ]) {
      const r = runs(passed(timed(3, 200)), second);
      expect(main('cmd', r.run, r.log)).toBe(second.status || 1);
    }
  });
});

describe('complaint', () => {
  it('offers no comment over 500 ms', () => {
    expect(complaint({ ...timed(2, 600), limit: 500 })).toContain('No comment excuses');
    expect(complaint({ ...timed(3, 600), limit: 100 })).toContain('No comment excuses');
  });
});

describe('runTimed', () => {
  // `node -e` takes the flags added after `--` as its own arguments
  const node = (script: string) => ['node', '-e', script, '--'];

  it('reads back the times the reporter wrote, and the status', () => {
    const write = "require('fs').writeFileSync(process.env.TEST_TIMES, '{}'); process.exit(4)";
    expect(runTimed(node(write))).toEqual({ status: 4, times: {} });
  });

  it('gives no times when none were written', () => {
    expect(runTimed(node('0'))).toEqual({ status: 0, times: null });
  });
});
