// `--attach` came in gh 2.99.0 for PRs, and by 2.104.0 for issues (ci#144), so
// the check also asks `gh issue edit --help`. A floor, not a pin. Attach
// actions upgrade a lagging runner's gh:
//
//     node lib/gh.ts check [--issue]
//
// Also commandIn and ghIn, for lib/attach.ts.

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { must } from './must.ts';

/** The first gh with `--attach` on `gh pr create`, `gh pr edit` and `gh pr comment`. */
export const MIN_GH = '2.99.0';

/** The gh ci#144's V10 found `gh issue edit --attach` working on. */
export const MIN_GH_ISSUE = '2.104.0';

/**
 * A version's numbers from `gh --version`'s first line, or null.
 */
export function ghVersion(text: string): [number, number, number] | null {
  const m = /gh version (\d+)\.(\d+)\.(\d+)/.exec(text);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/**
 * Whether `have` is at least `want`.
 */
function atLeast(have: readonly number[], want: readonly number[]) {
  for (const [i, number] of want.entries()) {
    if (must(have[i]) > number) return true;
    if (must(have[i]) < number) return false;
  }
  return true;
}

/**
 * Throws, saying what to install, unless gh is new enough (with `issue`, also lists `--attach`).
 *
 * @param version what `gh --version` prints
 * @param options help: what `gh issue edit --help` prints
 */
export function checkGh(
  version: () => string = ghVersionText,
  { issue = false, help = issueEditHelp }: { issue?: boolean; help?: () => string } = {},
) {
  let text = '';
  try {
    text = version();
  } catch {
    // No gh at all: the message below covers it.
  }
  const have = ghVersion(text);
  const floor = issue ? MIN_GH_ISSUE : MIN_GH;
  const want = ghVersion(`gh version ${floor}`) as [number, number, number];
  const shows = have ? `yours is ${have.join('.')}` : 'none found';
  const install = issue
    ? `install gh ≥ ${floor.split('.').slice(0, 2).join('.')}, which can attach files to an issue`
    : 'install gh ≥ 2.99, which can attach files to a PR';
  if (!have || !atLeast(have, want)) {
    throw new Error(`${install} (\`gh --version\` shows yours; ${shows})`);
  }
  if (issue && !/(^|\s)--attach\b/m.test(help())) {
    throw new Error(`${install} (yours, ${have.join('.')}, has no \`gh issue edit --attach\`)`);
  }
}

/** What the installed gh's `gh issue edit --help` prints. */
function issueEditHelp() {
  const result = spawnSync('gh', ['issue', 'edit', '--help'], { encoding: 'utf8' });
  if (result.error) throw result.error;
  return `${result.stdout}${result.stderr}`;
}

/** What the installed gh's `--version` prints. */
function ghVersionText() {
  // With no gh at all, stdout is null: no version, which checkGh names.
  const result = spawnSync('gh', ['--version'], { encoding: 'utf8' });
  if (result.error) throw result.error;
  return result.stdout;
}

/** Runs a command in a folder with these arguments. */
export type Command = (
  args: string[],
  options?: { env?: Record<string, string | undefined>; allowFail?: boolean },
) => { status: number | null; stdout: string; stderr: string };

/**
 * A command run in `cwd`, returning what it printed; a failure throws
 * unless `allowFail`.
 */
export function commandIn(command: string, cwd: string): Command {
  return (args, { env, allowFail = false } = {}) => {
    const result = spawnSync(command, args, { cwd, encoding: 'utf8', env });
    // A command that couldn't start printed nothing, whatever the types say.
    const printed = result as { stdout: string | null; stderr: string | null };
    const out = { status: result.status, stdout: printed.stdout ?? '', stderr: printed.stderr ?? '' };
    if (out.status !== 0 && !allowFail) {
      throw new Error(`${command} ${args[0]} failed: ${(out.stderr || out.stdout).trim().slice(-800)}`);
    }
    return out;
  };
}

/**
 * gh in `cwd`, returning what it printed; a failure throws unless
 * `allowFail`.
 */
export function ghIn(cwd: string): Command {
  return commandIn('gh', cwd);
}

/**
 * The command line; returns its exit code.
 */
export function main(
  argv: readonly string[],
  {
    version,
    help,
    error = console.error,
  }: { version?: () => string; help?: () => string; error?: (line: string) => void } = {},
) {
  const issue = argv[1] === '--issue';
  if (argv[0] !== 'check' || argv.length !== (issue ? 2 : 1)) {
    error('usage: node lib/gh.ts check [--issue]');
    return 2;
  }
  try {
    checkGh(version, { issue, help });
  } catch (e) {
    error(e instanceof Error ? e.message : String(e));
    return 1;
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2));
}
