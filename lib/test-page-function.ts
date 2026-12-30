// A page script made callable in a test, the way `evaluate` would run it.

import { compileFunction } from 'node:vm';

/** `body` as a function of `params`, run in the test's own global scope. */
export const pageFunction = <F = () => unknown>(body: string, params: string[] = []) =>
  compileFunction(body, params) as unknown as F;
