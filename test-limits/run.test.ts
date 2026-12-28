import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { again, main, report, type Runner, runTimed, TRIES } from './run.ts';

const file = path.join(tmpdir(), 'run.test.ts');
const timed = (line: number, ms: number) => ({ file, line, name: `t | ${line}`, ms });
const passed = (...tests: ReturnType<typeof timed>[]) => ({ status: 0, times: { tests, hooks: [] } });

function runs(...results: ReturnType<Runner>[]) {
  const commands: string[] = [];
  const run: Runner = (command) => {
    commands.push(command.join(' '));
    // the last result stands for every later run
    return results[Math.min(commands.length, results.length) - 1];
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

  it('times a slow test again, and passes one that is fast then', () => {
    const r = runs(passed(timed(3, 900)), passed(timed(3, 20)));
    expect(main('cmd', r.run, r.log)).toBe(0);
    expect(r.commands[1]).toContain('--no-file-parallelism --coverage.enabled=false');
    expect(r.commands[1]).toContain('run.test.ts --no-file-parallelism');
    expect(r.said()).not.toContain('::warning');
  });

  it('fails a test that is slow on every try, with its best time', () => {
    const times = [900, 700, 650, 800].map((ms) => passed(timed(3, ms)));
    const r = runs(...times);
    expect(main('cmd', r.run, r.log)).toBe(1);
    expect(r.commands).toHaveLength(1 + TRIES);
    expect(r.said()).toContain('took 650 ms; the limit is 500 ms.%0AMake it faster.');
  });

  it('passes a test that a busy runner slowed, at its first fast try, and runs no more', () => {
    const r = runs(passed(timed(3, 900)), passed(timed(3, 700)), passed(timed(3, 160)));
    expect(main('cmd', r.run, r.log)).toBe(0);
    expect(r.commands).toHaveLength(3);
  });

  it('times again only the files of the tests still over', () => {
    const other = { ...timed(3, 900), file: path.join(tmpdir(), 'other.test.ts') };
    const r = runs(passed(timed(3, 900), other), passed(timed(3, 900), { ...other, ms: 20 }));
    expect(main('cmd', r.run, r.log)).toBe(1);
    expect(r.commands[1]).toContain('other.test.ts');
    expect(r.commands[2]).not.toContain('other.test.ts');
  });

  it('passes a test that only fails when timed again but is fast there', () => {
    const second = {
      status: 1,
      times: { tests: [timed(3, 20), { ...timed(4, 1), failed: true as const }], hooks: [] },
    };
    const r = runs(passed(timed(3, 900), timed(4, 10)), second);
    expect(main('cmd', r.run, r.log)).toBe(0);
    expect(r.said()).toContain('try 1 failed');
  });

  it('still fails a slow test that no later try can time', () => {
    for (const second of [
      { status: 1, times: null },
      { status: 1, times: { tests: [{ ...timed(3, 1), failed: true as const }], hooks: [] } },
    ]) {
      const r = runs(passed(timed(3, 900)), second);
      expect(main('cmd', r.run, r.log)).toBe(1);
      expect(r.said()).toContain('took 900 ms');
    }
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

describe('again', () => {
  it('keeps the command’s settings, and none of its reports', () => {
    const command = ['npx', 'vitest', 'run', '--config', 'a--reporter', '--reporter=junit', '--outputFile.junit=r.xml'];
    expect(again(command, ['a.test.ts'])).toEqual([
      ...command.slice(0, 5),
      'a.test.ts',
      '--no-file-parallelism',
      '--coverage.enabled=false',
    ]);
  });
});

describe('runTimed, its command and its files', () => {
  // writes the flags it was given where the times go, and that place beside itself
  const script =
    "const fs=require('fs');fs.writeFileSync(process.env.TEST_TIMES,JSON.stringify({args:process.argv.slice(1),out:process.env.TEST_TIMES}))";
  const given = (...args: string[]) => {
    const { times } = runTimed(['node', '-e', script, '--', ...args]);
    return times as unknown as { args: string[]; out: string };
  };
  const reporters = (args: string[]) => args.filter((a) => a.startsWith('--reporter=')).slice(0, -1);

  it.each([
    ['', ['--reporter=default']],
    ['true', ['--reporter=default', '--reporter=github-actions']],
  ])('names Vitest’s own reporters when the command names none (Actions "%s")', (actions, expected) => {
    vi.stubEnv('GITHUB_ACTIONS', actions);
    expect(reporters(given().args)).toEqual(expected);
    vi.unstubAllEnvs();
  });

  it('adds none to a command that names one, and leaves no directory', () => {
    const { args, out } = given('--reporter=junit', 'x');
    expect(reporters(args)).toEqual(['--reporter=junit']);
    expect(args).toContain('--includeTaskLocation');
    expect(existsSync(path.dirname(out))).toBe(false);
  });
});

describe('report', () => {
  const t = (name: string, ms: number) => ({ file, line: 1, name, ms });
  const empty = { over: [], near: [], slowHooks: [] };
  const row = (name: string, ms: number) => `| ${name} | \`${path.relative(process.cwd(), file)}\` | ${ms} |`;
  const head = '| Test | File | ms |\n| --- | --- | --- |';

  it('lists the ten slowest, slowest first, and no empty section', () => {
    const tests = Array.from({ length: 11 }, (_, i) => t(`t${i}`, (i * 7) % 11));
    const rows = [...tests].sort((a, b) => b.ms - a.ms).slice(0, 10);
    expect(report({ tests, hooks: [] }, empty, [])).toBe(
      `### Unit test times\n\n**Slowest**\n\n${head}\n${rows.map((r) => row(r.name, r.ms)).join('\n')}`,
    );
  });

  it('has a section for each kind, with names fit for a table', () => {
    const verdict = { ...empty, near: [t('n', 450)], slowHooks: [t('', 600)] };
    const text = report({ tests: [], hooks: [] }, verdict, [t('a |  b\n c', 550.4)]);
    expect(text).toBe(
      [
        '### Unit test times',
        `**Over the limit**\n\n${head}\n${row('a \\| b c', 550)}`,
        `**Within 20% of the limit**\n\n${head}\n${row('n', 450)}`,
        `**Setup over 500 ms (not failed)**\n\n${head}\n${row('(whole file)', 600)}`,
      ].join('\n\n'),
    );
  });
});

describe('main, what it says and reads', () => {
  it('splits the command at any run of spaces, and takes it from TEST_COMMAND', () => {
    const r = runs(passed(timed(3, 1)), passed(timed(3, 1)));
    main('  a   b ', r.run, r.log);
    vi.stubEnv('TEST_COMMAND', 'c d');
    main(undefined, r.run, r.log);
    vi.unstubAllEnvs();
    expect(r.commands).toEqual(['a b', 'c d']);
  });

  it('runs npm’s coverage script when no command is given', () => {
    vi.stubEnv('TEST_COMMAND', '');
    const r = runs(passed(timed(3, 1)));
    main(undefined, r.run, r.log);
    vi.unstubAllEnvs();
    expect(r.commands).toEqual(['npm run test:coverage --']);
  });

  it('says what it times again, names each file once, and writes the summary', () => {
    const out = path.join(tmpdir(), 'summary.md');
    vi.stubEnv('GITHUB_STEP_SUMMARY', out);
    const slow = passed(timed(3, 900), timed(3, 901));
    const r = runs(slow, slow);
    expect(main('cmd', r.run, r.log)).toBe(1);
    vi.unstubAllEnvs();
    expect(r.said()).toContain('timing 2 slow tests again, by file (try 1 of 3)');
    expect(r.said()).toContain(`(try ${TRIES} of ${TRIES})`);
    expect(r.commands[1].match(/run\.test\.ts/g)).toHaveLength(1);
    expect(readFileSync(out, 'utf8')).toContain('**Over the limit**');
  });
});
