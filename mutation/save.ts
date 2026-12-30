// Says whether a PR's mutation run left results worth saving, also when it was canceled or
// ran out of time.
//
// Stryker, when interrupted, writes what it tested. A mutant it didn't reach isn't in the file, so
// the next run tests it. Cut off sooner, it leaves the restored file, or half of one. Neither is
// saved: the PR's next run starts from its newest results.
//
// Usage: node save.ts <a file written just before Stryker started>
// Writes the output `exist`, 'true' when the results should be saved.

import { statSync } from 'node:fs';
import path from 'node:path';
import { setOutput } from '../lib/actions.ts';
import { appRoot } from '../lib/app.ts';
import { isMain } from '../lib/entry.ts';
import { RESULTS } from './caught.ts';
import { allMutants, parseReport, readText } from './report.ts';
import { must } from '../lib/must.ts';

/** When `file` was last written, 0 without one. */
function written(file: string) {
  return statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0;
}

/**
 * The command line. Returns the exit code.
 */
export function main([before]: string[], root: string = appRoot()) {
  const file = path.join(root, RESULTS);
  const results = written(file) > written(path.join(root, must(before))) ? parseReport(readText(file)) : null;
  console.log(
    results === null
      ? 'This run left no results to save.'
      : `Saving ${allMutants(results).length} mutant results for the next run.`,
  );
  setOutput('exist', String(results !== null));
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
