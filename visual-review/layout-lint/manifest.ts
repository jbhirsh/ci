// What a states file holds (run.ts reads it, coverage.ts checks against it).

import type { StateInput } from './state.ts';

/**
 * A one-component mock names `"scope"` (and `"mockScope"` if different), cutting pictures and
 * measures to it. A much smaller unscoped mock fails with "set a scope".
 */
type ManifestState = Omit<StateInput, 'out' | 'drift'> & { notChecked?: string };

export type Manifest = {
  out: string;
  states: ManifestState[];
  /** new html no screen can show: its name and why (coverage.ts) */
  coverageNotShown?: Record<string, string>;
};
