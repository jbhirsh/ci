// Self-test of the weekly audit against an app:
// `node audit/selftest.ts <app dir>`. Checks settings and graph folders, then
// dry-runs knip and jscpd. Knip suppressions or a missing `jscpd` script fail
// it. Lychee and Graphviz aren't run, as the action installs them.

import { existsSync } from 'node:fs';
import path from 'node:path';
import { appConfig } from '../lib/app.ts';
import { main, settings, spawn as realSpawn } from './run.ts';
import type { Spawn } from './run.ts';
import { isMain } from '../lib/entry.ts';

/**
 * @param root
 * @param spawn how to run the tools
 * @returns what to print; throws on a problem (both checks', when both have one)
 */
export function selftest(root: string, spawn: Spawn = realSpawn): string[] {
  const { graph } = settings(appConfig('audit', root));
  const missing = graph.filter((folder) => !existsSync(path.join(root, folder)));
  if (missing.length > 0) {
    throw new Error(`audit.graph names what isn't there: ${missing.join(', ')}`);
  }
  const lines = [`audit: the graph would draw ${graph.join(', ')}.`];
  // Both checks run, so an app with a problem in each hears of both at once.
  const failures = [];
  for (const check of ['knip', 'jscpd']) {
    try {
      const done = main([check, '--dry-run'], {
        root,
        env: {},
        spawn,
        gh: () => {
          throw new Error('a dry run calls no gh');
        },
        summary: () => {},
        setOutput: () => {},
        now: new Date(),
      });
      lines.push(`audit: ${done}`);
    } catch (error) {
      failures.push(`${check}: ${(error as Error).message}`);
    }
  }
  if (failures.length > 0) throw new Error(failures.join('\n'));
  return lines;
}

/**
 * Runs the self-test on the app at `argv[0]` and returns the exit code.
 */
export function cli(argv: string[], log: (line: string) => void = console.log): number {
  try {
    for (const line of selftest(path.resolve(argv[0] ?? '.'))) log(line);
    return 0;
  } catch (error) {
    log(`audit self-test failed: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

if (isMain(import.meta.url)) {
  process.exitCode = cli(process.argv.slice(2));
}
