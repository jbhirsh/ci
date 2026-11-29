// Checks, without probing anything, that the probe can run for an app:
//
//   node probe/selftest.ts <app checkout>
//
// Each driver is checked on its own key in the app's `.github/ci.json`.
// With no key, the app doesn't use that driver yet, and that's said, not
// failed. With `probe` (web/), it checks that
//   - the settings parse (settings.ts);
//   - the app's lockfile pins Playwright, the release web/action.yml
//     installs alone (lib/app.ts's appPackageVersion);
//   - a workflow calls jbhirsh/ci/probe/web@.
// With `probe-node` (node/), that
//   - the settings parse;
//   - a workflow calls jbhirsh/ci/probe/node@.
// node/'s entry isn't looked for: the app builds it in the job, before the
// probe. The workflows are read as text: the self-test runs with this
// repo's runtime packages only, which hold no YAML parser, and launches no
// browser or server. Prints what it checked; exits non-zero, naming each
// problem.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { appPackageVersion } from '../lib/app.ts';
import { loadNodeSettings, loadSettings } from './settings.ts';
import type { NodeSettings, ProbeSettings } from './settings.ts';

const CALL = 'jbhirsh/ci/probe/web@';
const NODE_CALL = 'jbhirsh/ci/probe/node@';

/** The problem a missing caller is, or null, saying which workflows call `call`. */
function callers(root: string, call: string, log: (line: string) => void): string | null {
  const dir = path.join(root, '.github', 'workflows');
  const found = existsSync(dir)
    ? readdirSync(dir).filter(
        (file) =>
          /\.ya?ml$/.test(file) && readFileSync(path.join(dir, file), 'utf8').includes(call),
      )
    : [];
  if (found.length === 0) return `no workflow in .github/workflows calls ${call}main`;
  log(`probe: ${found.join(', ')} call${found.length === 1 ? 's' : ''} ${call}main`);
  return null;
}

/** The web driver's problems. */
function web(root: string, log: (line: string) => void): string[] {
  let settings: ProbeSettings | null;
  try {
    settings = loadSettings(root);
  } catch (error) {
    return [`settings: ${error instanceof Error ? error.message : error}`];
  }
  if (!settings) {
    log("probe: no probe settings; the app doesn't use the probe yet");
    return [];
  }
  log(
    `probe: settings parse (${settings.pages.length} page(s), ${settings.requests.length} request(s) to time)`,
  );
  const problems: string[] = [];
  try {
    log(`probe: the app's lockfile pins Playwright ${appPackageVersion(root, 'playwright')}`);
  } catch (error) {
    problems.push(`Playwright: ${error instanceof Error ? error.message : error}`);
  }
  const caller = callers(root, CALL, log);
  return caller ? [...problems, caller] : problems;
}

/** The node driver's problems. */
function node(root: string, log: (line: string) => void): string[] {
  let settings: NodeSettings | null;
  try {
    settings = loadNodeSettings(root);
  } catch (error) {
    return [`settings: ${error instanceof Error ? error.message : error}`];
  }
  if (!settings) {
    log("probe: no probe-node settings; the app doesn't use the node driver yet");
    return [];
  }
  log(
    `probe: probe-node settings parse (${settings.request.name} to ${settings.entry}, ${settings.env.length} env name(s))`,
  );
  const caller = callers(root, NODE_CALL, log);
  return caller ? [caller] : [];
}

/**
 * The problems found in the app at `root`, saying what it checked to `log`.
 */
export function selftest(root: string, log: (line: string) => void = console.log): string[] {
  return [...web(root, log), ...node(root, log)];
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const problems = selftest(path.resolve(process.argv[2] ?? '.'));
  for (const problem of problems) console.error(`probe selftest: ${problem}`);
  process.exitCode = problems.length > 0 ? 1 : 0;
}
