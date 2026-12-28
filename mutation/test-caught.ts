// What the unit and integration tests of caught share.

import type { Mutant, Report } from './report.ts';

export const mutant = (id: string, line: number, more: Partial<Mutant> = {}): Mutant => ({
  id,
  status: 'Killed',
  mutatorName: 'BooleanLiteral',
  replacement: 'false',
  location: { start: { line, column: 1 }, end: { line, column: 5 } },
  killedBy: ['1'],
  ...more,
});

export const SOURCE = ['export const a = true;', 'export const b = true;', 'export const c = true;'].join('\n') + '\n';

/** main's results: the card test caught lines 1 and 3 of App, another test line 2. */
export const baseline: Report = {
  files: {
    'src/App.tsx': {
      source: SOURCE,
      mutants: [mutant('a', 1), mutant('b', 2, { killedBy: ['2'] }), mutant('c', 3)],
    },
  },
  testFiles: {
    'src/__tests__/Card.test.tsx': { tests: [{ id: '1', name: 'shows the card' }] },
    'src/__tests__/Other.test.tsx': { tests: [{ id: '2', name: 'other' }] },
  },
};
