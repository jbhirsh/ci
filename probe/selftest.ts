// Checks, without probing, that the probe can run for an app:
//
//   node probe/selftest.ts <app checkout>
//
// A driver whose key (`probe`, `probe-node`) is absent from `.github/ci.json` is skipped. node/'s entry
// isn't looked for: the app builds it in the job. Workflows are read as text: this runs with no YAML
// parser, browser or server.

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
        (file) => /\.ya?ml$/.test(file) && readFileSync(path.join(dir, file), 'utf8').includes(call),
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
    return [`settings: ${error instanceof Error ? error.message : String(error)}`];
  }
  if (!settings) {
    log("probe: no probe settings; the app doesn't use the probe yet");
    return [];
  }
  log(`probe: settings parse (${settings.pages.length} page(s), ${settings.requests.length} request(s) to time)`);
  const problems: string[] = [];
  try {
    log(`probe: the app's lockfile pins Playwright ${appPackageVersion(root, 'playwright')}`);
  } catch (error) {
    problems.push(`Playwright: ${error instanceof Error ? error.message : String(error)}`);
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
    return [`settings: ${error instanceof Error ? error.message : String(error)}`];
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
