// Stand-in programs for unit tests, which start no real one. They answer `execFileSync`,
// `spawnSync` and a promisified `execFile` in this process. They end as Node's own do on output
// too big, a failure and a missing program. A test file asks for them with
//
//     vi.mock('node:child_process', async () => (await import('../lib/test-programs.ts')).childProcess);

import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

type Options = {
  cwd?: string;
  encoding?: BufferEncoding | 'buffer' | null;
  env?: Record<string, string | undefined>;
  input?: string;
  maxBuffer?: number;
};
type Ran = { status: number; stdout: string; stderr: string };
/** What a program does with its arguments: what it prints, or how it ends. */
export type Program = (
  args: string[],
  run: { cwd: string; env: Record<string, string | undefined>; input: string },
) => string | Partial<Ran>;

type State = { programs: Map<string, Program>; repos: Map<string, Record<string, string>> };
// On the global object, as `vi.resetModules()` gives a script run in a test a fresh copy of this file.
const KEY = Symbol.for('jbhirsh-ci-test-programs');
const fresh = (): State => ({ programs: new Map(), repos: new Map() });
const state = ((globalThis as { [KEY]?: State })[KEY] ??= fresh());

/** Makes `name` a program that does this, until the file ends or it is given another. */
export function program(name: string, run: Program) {
  state.programs.set(name, run);
}

/** Takes `name` away, as on a machine that doesn't have it. */
export function noProgram(name: string) {
  state.programs.delete(name);
}

/** Node's default for a child's output, in bytes. */
const MAX_BUFFER = 1024 * 1024;

function run(name: string, args: readonly string[], options: Options) {
  const program: Program | undefined = state.programs.get(name);
  const text = (s: string) => {
    const bytes = Buffer.from(s);
    return options.encoding && options.encoding !== 'buffer' ? bytes.toString(options.encoding) : bytes;
  };
  const failed = (code: string) => ({
    status: null,
    stdout: undefined,
    stderr: undefined,
    error: Object.assign(new Error(`spawnSync ${name} ${code}`), { code }),
  });
  if (!program || (options.cwd !== undefined && !existsSync(options.cwd))) return failed('ENOENT');
  const said: ReturnType<Program> = program([...args], {
    cwd: options.cwd ?? process.cwd(),
    env: options.env ?? process.env,
    input: options.input ?? '',
  });
  const ran: Ran = { status: 0, stdout: '', stderr: '', ...(typeof said === 'string' ? { stdout: said } : said) };
  const most = options.maxBuffer ?? MAX_BUFFER;
  if (Math.max(Buffer.byteLength(ran.stdout), Buffer.byteLength(ran.stderr)) > most) {
    return { ...failed('ENOBUFS'), stdout: text(ran.stdout), stderr: text(ran.stderr) };
  }
  return { status: ran.status, stdout: text(ran.stdout), stderr: text(ran.stderr), error: undefined };
}

const failure = (name: string, args: readonly string[], stderr: unknown) =>
  new Error(`Command failed: ${[name, ...args].join(' ')}\n${String(stderr)}`);

function execFileSync(name: string, args: readonly string[] = [], options: Options = {}) {
  const ran = run(name, args, options);
  if (ran.error) throw ran.error;
  if (ran.status !== 0) throw Object.assign(failure(name, args, ran.stderr), ran);
  return ran.stdout;
}

function spawnSync(name: string, args: readonly string[] = [], options: Options = {}) {
  return run(name, args, options);
}

/** Only `promisify(execFile)` works, the one way the tools use it. Node's own answers text by default. */
const execFile = {
  [promisify.custom]: (name: string, args: readonly string[] = [], options: Options = {}) => {
    const { status, stdout, stderr, error } = run(name, args, { encoding: 'utf8', ...options });
    if (error)
      return Promise.reject(
        Object.assign(new Error(error.message.replace('spawnSync', 'spawn')), { code: error.code }),
      );
    if (status !== 0)
      return Promise.reject(Object.assign(failure(name, args, stderr), { code: status, stdout, stderr }));
    return Promise.resolve({ stdout, stderr });
  },
};

/** `node:child_process` with only these, so a test that starts a program another way fails. */
export const childProcess = { execFile: Object.assign(() => {}, execFile), execFileSync, spawnSync };

/** Writes files under `root`, making their folders. */
function write(root: string, files: Record<string, string>) {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
}

/**
 * A checkout as the stand-in git knows it. These files are in the folder, and committed on
 * `origin/main`. What a test writes there later is neither tracked nor committed.
 */
export function committed(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), 'committed-'));
  write(root, files);
  state.repos.set(realpathSync(root), { ...files });
  return root;
}

/** The two things most tools ask git: the tracked files, and a file as `origin/main` holds it. */
const git: Program = (args, { cwd }) => {
  const [root, rest] = args[0] === '-C' ? [args[1], args.slice(2)] : [cwd, args];
  const files: Record<string, string> | undefined = existsSync(root) ? state.repos.get(realpathSync(root)) : undefined;
  if (!files) return { status: 128, stderr: 'fatal: not a git repository (or any of the parent directories): .git\n' };
  if (rest.join(' ') === 'ls-files -z') {
    return Object.keys(files)
      .sort()
      .map((file) => `${file}\0`)
      .join('');
  }
  const [ref, file] = rest[0] === 'show' && rest.length === 2 ? rest[1].split(/:(.*)/s) : [];
  if (!ref) throw new Error(`the stand-in git has no answer for: git ${args.join(' ')}`);
  if (ref !== 'origin/main' || files[file] === undefined) {
    return { status: 128, stderr: `fatal: invalid object name '${rest[1]}'.\n` };
  }
  return files[file];
};
program('git', git);
