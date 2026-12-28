// What the unit and integration tests of gate share.

import type { Run } from './gate.ts';

export const SHA = '0123456789abcdef0123456789abcdef01234567';

export function run(over: Partial<Run>): Run {
  return {
    id: 1,
    name: 'CI',
    path: '.github/workflows/ci.yml',
    event: 'pull_request',
    status: 'completed',
    conclusion: 'success',
    ...over,
  };
}
