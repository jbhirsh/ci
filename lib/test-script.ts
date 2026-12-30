// Test helper running a script's command line in process, so coverage
// and Stryker see its lines (ci#157). argv, env and exitCode are set, then
// restored. Keep the child-process test beside it: only that checks what
// `node` does with the exit code.
//
// - Unawaited promises run after restore, losing status; `process.exit` throws.
// - `vi.resetModules()` resets the whole file.
// - Import the script in the test file: Stryker runs only tests that import what changed. Not
//   one with many constants: they're then tested here alone.

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { vi } from 'vitest';

type Env = Record<string, string | undefined>;

// What a script keeps of this test file's environment. TMPDIR is removed with the file. The rest
// keeps git and gh off the network (vitest.config.ts).
const KEPT = ['TMPDIR', 'GIT_ALLOW_PROTOCOL', 'HTTPS_PROXY', 'https_proxy', 'NO_PROXY', 'no_proxy'];

/** Makes Node's own `process.env` hold exactly `values`, so it keeps its string-only rules. */
function setEnv(values: Env) {
  for (const name of Object.keys(process.env)) Reflect.deleteProperty(process.env, name);
  for (const [name, value] of Object.entries(values)) {
    if (value !== undefined) process.env[name] = value;
  }
}

/**
 * Imports `file` afresh with `exitCode` cleared and `argv` and `env` set, restoring after. Returns the exit code,
 * or undefined.
 */
async function importFresh(file: string, argv: string[], env?: Env): Promise<number | string | null | undefined> {
  const saved = { argv: process.argv, env: { ...process.env }, exitCode: process.exitCode };
  process.argv = argv;
  if (env) setEnv({ ...Object.fromEntries(KEPT.map((name) => [name, saved.env[name]])), ...env });
  process.exitCode = undefined;
  try {
    vi.resetModules();
    // A relative path would be taken for a package's name when no test has loaded the file yet.
    await import(path.resolve(file));
    return process.exitCode;
  } finally {
    process.argv = saved.argv;
    setEnv(saved.env);
    process.exitCode = saved.exitCode;
  }
}

/**
 * Runs `file` as `node file …args` with `env` as its environment, plus what `KEPT` names. Returns the
 * exit status, 0 if unset.
 */
export async function runAsScript(file: string, args: string[], env: Env): Promise<number> {
  return Number((await importFresh(file, [process.execPath, file, ...args], env)) ?? 0);
}

/** Imports `file` as a module, not a script; a guarded command line leaves no exit code. */
export async function importOnly(file: string): Promise<number | string | null | undefined> {
  return importFresh(file, process.argv);
}

// Reads only lib/actions.ts's setOutput blocks, throwing on other text so stray lines fail. gif/workflow.ts
// and sync/sync.ts write `name=value`, which their tests read.

/**
 * A fresh GITHUB_OUTPUT file and a reader of its step outputs by name (last wins), throwing on anything else.
 */
export function stepOutputs(): { file: string; read: () => Record<string, string> } {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'outputs-')), 'out');
  writeFileSync(file, '');
  const read = () => {
    const text = readFileSync(file, 'utf8');
    const blocks = [...text.matchAll(/^([\w-]+)<<(EOF_\w+)\n([\s\S]*?)\n\2\n/gm)];
    const rest = blocks.reduce((left, [block]) => left.replace(block, ''), text);
    if (rest) throw new Error(`GITHUB_OUTPUT holds more than setOutput's blocks: ${rest}`);
    return Object.fromEntries(blocks.map(([, name, , value]) => [name, value]));
  };
  return { file, read };
}
