import { describe, expect, it } from 'vitest';
import { commandProblem, entryProblem } from './commands.ts';
import type { AppFacts } from './commands.ts';

const facts: AppFacts = {
  scripts: new Set(['lint', 'test']),
  bins: new Set(['vite']),
  makeTargets: new Set(['check']),
  read: (file) => (file === 'ci.yml' ? '      - name: Step\n' : null),
};

describe('commandProblem, the words of a command', () => {
  it('reads words however much space is between them or round them', () => {
    expect(commandProblem('  npm   run   lint  ', facts)).toBeNull();
    expect(commandProblem('\tnpm\trun\tlint', facts)).toBeNull();
    expect(commandProblem('npm  run  nope', facts)).toBe('package.json has no "nope" script');
    expect(commandProblem('  make  check', facts)).toBeNull();
    expect(commandProblem('', facts)).toBe('"" isn\'t a command autofix knows (npm, npx, make, git, test)');
  });

  it('knows npm run-script as npm run', () => {
    expect(commandProblem('npm run-script lint', facts)).toBeNull();
    expect(commandProblem('npm run-script nope', facts)).toBe('package.json has no "nope" script');
  });

  it('takes a versioned npx package only whole, from a scope or not', () => {
    expect(commandProblem('npx foo@1.2', facts)).toBeNull();
    expect(commandProblem('npx @s/foo@1.2', facts)).toBeNull();
    expect(commandProblem('npx x/foo@1', facts)).toBe('no package in the lockfile installs "x/foo@1" for npx');
    expect(commandProblem('npx @s/x/foo@1', facts)).toBe('no package in the lockfile installs "@s/x/foo@1" for npx');
    expect(commandProblem('npx foo@', facts)).toBe('no package in the lockfile installs "foo@" for npx');
  });
});

describe('entryProblem, where the entry starts', () => {
  it('reads a step or a command only at the start of the entry', () => {
    expect(entryProblem('x the "Step" step of `ci.yml`', facts)).toMatch(/^an entry must start/);
    expect(entryProblem('x `npm test`', facts)).toMatch(/^an entry must start/);
    expect(entryProblem('the "Step" step of `ci.yml`', facts)).toBeNull();
    expect(entryProblem('`npm test`', facts)).toBeNull();
  });
});
