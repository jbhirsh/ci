// Autofix's settings: the `autofix` key of `.github/ci.json`, read from the
// default branch (../review/config.ts). Nothing here adds a check.
//
//     node settings.ts    CONFIG_REF; output `advisor`

import { setOutput } from '../lib/actions.ts';
import { appRoot } from '../lib/app.ts';
import { advisorSetting, checkEngine, loadConfig, onlyKnownKeys, stringList } from '../review/config.ts';
import { isMain } from '../lib/entry.ts';

export const DEFAULT_CHECKS = [
  'the `run:` steps of `.github/workflows/ci.yml` that can run here (copy their commands)',
];
export const DEFAULT_CANNOT_RUN = ['E2E', 'visual regression', 'deployment smoke tests', 'mutation testing'];

// ciFixChecks: what the CI fixer must get green, mirroring CI steps (default: ci.yml's `run:` steps).
// reviewFixChecks default to them. cannotRun defaults to DEFAULT_CANNOT_RUN. exempt: `name:` to reason; those
// never wake autofix. engine: ignored, only "sdk". advisor: e.g. "opus".
export type AutofixSettings = {
  ciFixChecks: string[];
  reviewFixChecks: string[];
  cannotRun: string[];
  /** workflow name → why */
  exempt: Record<string, string>;
  advisor: string | null;
};

function reasons(value: unknown): Record<string, string> {
  if (value === undefined) return {};
  if (
    typeof value !== 'object' ||
    value === null ||
    Array.isArray(value) ||
    !Object.values(value as Record<string, unknown>).every((v) => typeof v === 'string' && v.trim() !== '')
  ) {
    throw new Error('.github/ci.json: "autofix.exempt" must map each workflow name to the reason it is exempt');
  }
  return value as Record<string, string>;
}

export function autofixSettings(where: { root: string; ref?: string }): AutofixSettings {
  const section = loadConfig('autofix', where);
  onlyKnownKeys('autofix', section, ['ciFixChecks', 'reviewFixChecks', 'cannotRun', 'exempt', 'engine', 'advisor']);
  checkEngine('autofix.engine', section.engine);
  const ciFixChecks = stringList('autofix.ciFixChecks', section.ciFixChecks, DEFAULT_CHECKS);
  return {
    ciFixChecks,
    reviewFixChecks: stringList('autofix.reviewFixChecks', section.reviewFixChecks, ciFixChecks),
    cannotRun: stringList('autofix.cannotRun', section.cannotRun, DEFAULT_CANNOT_RUN),
    exempt: reasons(section.exempt),
    advisor: advisorSetting('autofix.advisor', section.advisor),
  };
}

if (isMain(import.meta.url)) {
  const settings = autofixSettings({ root: appRoot(), ref: process.env.CONFIG_REF || undefined });
  setOutput('advisor', settings.advisor ?? '');
}
