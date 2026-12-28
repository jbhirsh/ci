import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { runTimed } from './run.ts';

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

describe('runTimed, what it sets for node', () => {
  const script = "require('fs').writeFileSync(process.env.TEST_TIMES,JSON.stringify({node:process.env.NODE_OPTIONS}))";
  const preload = `--import=${pathToFileURL(path.join(import.meta.dirname, 'starts.ts')).href}`;

  it.each([
    ['', preload],
    ['--no-warnings', `--no-warnings ${preload}`],
  ])('adds its preload to NODE_OPTIONS "%s"', (given, expected) => {
    vi.stubEnv('NODE_OPTIONS', given);
    const { times } = runTimed(['node', '-e', script, '--']);
    expect((times as unknown as { node: string }).node).toBe(expected);
    vi.unstubAllEnvs();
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
    // the command's own two, then what runTimed adds and nothing else
    expect(args.slice(0, 2)).toEqual(['--reporter=junit', 'x']);
    expect(args).toHaveLength(4);
    expect(args).toContain('--includeTaskLocation');
    expect(existsSync(path.dirname(out))).toBe(false);
  });
});
