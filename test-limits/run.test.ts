import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { again, complaint, main, report, type Runner, TRIES } from './run.ts';

const file = path.join(tmpdir(), 'run.test.ts');
writeFileSync(file, ['// slow-test: why', "it('a', () => {});", "it('b', () => {});"].join('\n'));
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

const usual = () => 1;

describe('main, on a slow runner', () => {
  it('stretches the 100 ms by the runner’s factor, and says so', () => {
    const fits = runs(passed(timed(3, 200)), passed(timed(3, 130)));
    expect(main('cmd', fits.run, fits.log, () => 1.4)).toBe(0);
    const slower = runs(passed(timed(3, 200)), passed(timed(3, 150)));
    expect(main('cmd', slower.run, slower.log, () => 1.4)).toBe(1);
    expect(slower.said()).toContain('took 150 ms; the limit is 140 ms (100 ms, stretched for this slow runner).');
    expect(slower.said()).toContain('or add "// slow-test: <why>"');
  });

  it('leaves an integration test its 500 ms', () => {
    const own = { ...timed(2, 700), file: path.join(tmpdir(), 'a.integration.test.ts') };
    writeFileSync(own.file, '');
    const r = runs(passed(own), passed({ ...own, ms: 501 }));
    expect(main('cmd', r.run, r.log, () => 2)).toBe(1);
    expect(r.said()).toContain('took 501 ms; the limit is 500 ms.');
  });

  it('measures the runner beside each try', () => {
    const factors = [1, 1.5];
    const r = runs(passed(timed(3, 200)), passed(timed(3, 140)));
    expect(main('cmd', r.run, r.log, () => factors.shift()!)).toBe(0);
    expect(r.commands).toHaveLength(3);
  });
});

describe('main', () => {
  it('passes fast tests in one run', () => {
    const r = runs(passed(timed(3, 10)));
    expect(main('cmd', r.run, r.log, usual)).toBe(0);
    expect(r.commands).toEqual(['cmd']);
  });

  it('gives back a failing run’s status, and runs nothing again', () => {
    const r = runs({ status: 3, times: null });
    expect(main('cmd', r.run, r.log, usual)).toBe(3);
    expect(r.commands).toHaveLength(1);
  });

  it('fails when nothing was timed', () => {
    for (const times of [null, { tests: [], hooks: [] }]) {
      const r = runs({ status: 0, times });
      expect(main('cmd', r.run, r.log, usual)).toBe(1);
      expect(r.said()).toContain('no test was timed');
    }
  });

  it('times a slow test again, and passes one that is fast then', () => {
    const r = runs(passed(timed(3, 200)), passed(timed(3, 20)));
    expect(main('cmd', r.run, r.log, usual)).toBe(0);
    expect(r.commands[1]).toContain('--no-file-parallelism --coverage.enabled=false');
    expect(r.commands[1]).toContain('run.test.ts --no-file-parallelism');
    expect(r.said()).not.toContain('::warning');
  });

  it('fails a test that is slow on every try, with its best time', () => {
    const times = [900, 700, 650, 800].map((ms) => passed(timed(3, ms)));
    const r = runs(...times);
    expect(main('cmd', r.run, r.log, usual)).toBe(1);
    expect(r.commands).toHaveLength(1 + TRIES);
    expect(r.said()).toContain('took 650 ms; the limit is 100 ms.%0AMake it faster.');
  });

  it('says how to fix a test that is over 100 ms on every try', () => {
    const r = runs(passed(timed(3, 200)), passed(timed(3, 150)));
    expect(main('cmd', r.run, r.log, usual)).toBe(1);
    expect(r.said()).toContain('took 150 ms; the limit is 100 ms.%0AMake it faster, or add');
  });

  it('passes a test that a busy runner slowed, at its first fast try, and runs no more', () => {
    const r = runs(passed(timed(3, 900)), passed(timed(3, 700)), passed(timed(3, 60)));
    expect(main('cmd', r.run, r.log, usual)).toBe(0);
    expect(r.commands).toHaveLength(3);
  });

  it('reads no comment outside a test file', () => {
    const helper = path.join(tmpdir(), 'helper.ts');
    writeFileSync(helper, "// slow-test: why\nit('a', f);\n");
    const slow = passed({ file: helper, line: 2, name: 'a', ms: 200 });
    expect(main('cmd', runs(slow, slow).run, () => {}, usual)).toBe(1);
  });

  it('times again only the files of the tests still over', () => {
    const other = { ...timed(3, 900), file: path.join(tmpdir(), 'other.test.ts') };
    writeFileSync(other.file, '');
    const r = runs(passed(timed(3, 900), other), passed(timed(3, 900), { ...other, ms: 20 }));
    expect(main('cmd', r.run, r.log, usual)).toBe(1);
    expect(r.commands[1]).toContain('other.test.ts');
    expect(r.commands[2]).not.toContain('other.test.ts');
  });

  it('passes a test that only fails when timed again but is fast there', () => {
    const second = {
      status: 1,
      times: { tests: [timed(3, 20), { ...timed(4, 1), failed: true as const }], hooks: [] },
    };
    const r = runs(passed(timed(3, 900), timed(4, 10)), second);
    expect(main('cmd', r.run, r.log, usual)).toBe(0);
    expect(r.said()).toContain('try 1 failed');
  });

  it('still fails a slow test that no later try can time', () => {
    for (const second of [
      { status: 1, times: null },
      { status: 1, times: { tests: [{ ...timed(3, 1), failed: true as const }], hooks: [] } },
    ]) {
      const r = runs(passed(timed(3, 900)), second);
      expect(main('cmd', r.run, r.log, usual)).toBe(1);
      expect(r.said()).toContain('took 900 ms');
    }
  });
});

describe('main, a unit test that starts a program', () => {
  it('fails the step, and says what to do', () => {
    const r = runs({ status: 0, times: { tests: [timed(3, 1)], hooks: [], starts: [{ file, program: 'git' }] } });
    expect(main('cmd', r.run, r.log, usual)).toBe(1);
    expect(r.said()).toContain('this starts git. Fake it, or name the file *.integration.test.*.');
  });

  it('keeps a command of several lines in one annotation', () => {
    const starts = [{ file, program: 'git add a\ngit commit' }];
    const r = runs({ status: 0, times: { tests: [timed(3, 1)], hooks: [], starts } });
    main('cmd', r.run, r.log, usual);
    expect(r.said()).toContain('this starts git add a%0Agit commit. Fake it');
  });
});

describe('complaint', () => {
  it('offers no comment over 500 ms', () => {
    expect(complaint({ ...timed(2, 600), limit: 500 })).toContain('No comment excuses');
    expect(complaint({ ...timed(3, 600), limit: 100 })).toContain('No comment excuses');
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

describe('report', () => {
  const t = (name: string, ms: number) => ({ file, line: 1, name, ms });
  const empty = { over: [], near: [], slowHooks: [], refused: [], started: [] };
  const row = (name: string, ms: number) => `| ${name} | \`${path.relative(process.cwd(), file)}\` | ${ms} |`;
  const head = '| Test | File | ms |\n| --- | --- | --- |';

  it('lists the ten slowest, slowest first, and no empty section', () => {
    const tests = Array.from({ length: 11 }, (_, i) => t(`t${i}`, (i * 7) % 11));
    const rows = [...tests].sort((a, b) => b.ms - a.ms).slice(0, 10);
    expect(report({ tests, hooks: [] }, empty, [])).toBe(
      `### Test times\n\n**Slowest**\n\n${head}\n${rows.map((r) => row(r.name, r.ms)).join('\n')}`,
    );
  });

  it('has a section for each kind, with names fit for a table', () => {
    const verdict = { ...empty, near: [{ ...t('n', 90), limit: 100 }], slowHooks: [t('', 600)] };
    const text = report({ tests: [], hooks: [] }, verdict, [{ ...t('a |  b\n c', 150.4), limit: 100 }]);
    expect(text).toBe(
      [
        '### Test times',
        `**Over the limit**\n\n${head}\n${row('a \\| b c', 150)}`,
        `**Within 20% of the limit**\n\n${head}\n${row('n', 90)}`,
        `**Setup over 500 ms (not failed)**\n\n${head}\n${row('(whole file)', 600)}`,
      ].join('\n\n'),
    );
  });
});

describe('main, what it says and reads', () => {
  it('splits the command at any run of spaces, and takes it from TEST_COMMAND', () => {
    const r = runs(passed(timed(3, 1)), passed(timed(3, 1)));
    main('  a   b ', r.run, r.log, usual);
    vi.stubEnv('TEST_COMMAND', 'c d');
    main(undefined, r.run, r.log, usual);
    vi.unstubAllEnvs();
    expect(r.commands).toEqual(['a b', 'c d']);
  });

  it('runs npm’s coverage script when no command is given', () => {
    vi.stubEnv('TEST_COMMAND', '');
    const r = runs(passed(timed(3, 1)));
    main(undefined, r.run, r.log, usual);
    vi.unstubAllEnvs();
    expect(r.commands).toEqual(['npm run test:coverage --']);
  });

  it('says what it times again, writes the summary, and fails a comment that covers nothing', () => {
    const marked = path.join(tmpdir(), 'refused.test.ts');
    writeFileSync(marked, "// slow-test: why\ndescribe('d', f);\nit('a', f);\nit('b', f);\n");
    const out = path.join(tmpdir(), 'summary.md');
    vi.stubEnv('GITHUB_STEP_SUMMARY', out);
    // two slow tests in one file, which is timed again once
    const a = { file: marked, line: 3, name: 'a', ms: 200 };
    const slow = passed(a, { ...a, line: 4, name: 'b' });
    const r = runs(slow, slow);
    expect(main('cmd', r.run, r.log, usual)).toBe(1);
    vi.unstubAllEnvs();
    expect(r.said()).toContain('timing 2 slow tests again, by file (try 1 of 3)');
    expect(r.said()).toContain(`(try ${TRIES} of ${TRIES})`);
    expect(r.commands[1].match(/refused\.test\.ts/g)).toHaveLength(1);
    expect(r.said()).toContain('a "// slow-test:" comment excuses nothing: it covers one test');
    expect(readFileSync(out, 'utf8')).toContain('**Over the limit**');
  });
});

describe('complaint, at its edges', () => {
  it('offers a comment up to 500 ms, and only where there is none', () => {
    expect(complaint({ ...timed(3, 500), limit: 100 })).toContain('add "// slow-test: <why>"');
    expect(complaint({ ...timed(3, 400), limit: 500 })).toContain('No comment excuses');
  });
});
