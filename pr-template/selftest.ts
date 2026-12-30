// Self-test of the shared PR template against an app: `node pr-template/selftest.ts <app dir>`. The
// app needs the shape (structure.ts) in `.github/pull_request_template.md`, and visual review. Only
// shape is checked (ci#79), so a master change can't redden an app before the sync PR merges.

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { appConfig } from '../lib/app.ts';
import { problems } from './structure.ts';
import { isMain } from '../lib/entry.ts';

const TEMPLATE = '.github/pull_request_template.md';

/**
 * @returns what to print; throws on the first problem
 */
export function selftest(root: string): string[] {
  if (Object.keys(appConfig('visual-review', root)).length === 0) {
    throw new Error('the shared template needs visual review (a `visual-review` key)');
  }
  const file = path.join(root, TEMPLATE);
  if (!existsSync(file)) throw new Error(`${TEMPLATE} is missing`);
  const found = problems(readFileSync(file, 'utf8'));
  if (found.length > 0) throw new Error(`${TEMPLATE}: ${found.join('; ')}`);
  return [`pr-template: ${TEMPLATE} has the shared shape.`];
}

/**
 * Runs the self-test on the app at `argv[0]` and returns the exit code.
 */
export function cli(argv: string[], log: (line: string) => void = console.log): number {
  try {
    for (const line of selftest(path.resolve(argv[0] ?? '.'))) log(line);
    return 0;
  } catch (error) {
    log(`pr-template self-test failed: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

if (isMain(import.meta.url)) {
  process.exitCode = cli(process.argv.slice(2));
}
