// The PR GIFs workflow steps: record a PR's GIFs and attach them, so nothing
// goes in git. pr-gif.yml and pr-gif-attach.yml's actions run:
//
//     node gif/workflow.ts source|changed|record|check|attach
//
// Inputs come in env: PR, SCENARIOS, SIDE_BY_SIDE, AFTER_ONLY, AUTOMATIC.
//
// Only attach holds BOT_PR_TOKEN, and runs no PR code.
import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { appRoot } from '../lib/app.ts';
import { onlyComments, typescriptFor } from '../comment-only/git.ts';
import { ATTACH_MAX_BYTES, attachmentLinksIn } from '../lib/attach.ts';
import {
  HeadMovedError,
  attachToPr,
  attachmentTable,
  blockKeys,
  findBlock,
  gifNames,
  isAutomatic,
  recordedLine,
  shownFiles,
  staleNote,
  staleText,
  withBlock,
  withoutBlock,
} from './publish.ts';
import { HELPER_EXIT } from './scenario.ts';
import { loadSettings } from './settings.ts';
import type { Published } from './publish.ts';
import { must } from '../lib/must.ts';
import { isName, parseNameStatus, changedScenarios, fileScenarioName } from './changes.ts';
import { setOutputs } from './outputs.ts';
import { checkStep } from './run-check.ts';

/** Where record leaves the GIFs and attach reads them, from the step's folder. */
export const OUT = 'pr-gif';

/** What record wrote, beside the scenarios' folders in OUT. */
export const MANIFEST = 'pr-gif.json';

/** The most a manifest may weigh: a few hundred scenario names. */
export const MANIFEST_MAX_BYTES = 64 * 1024;

/** A full commit SHA. */
const SHA = /^[0-9a-f]{40}$/;

/** The workflow's inputs. */
export type Inputs = {
  pr: string;
  scenarios: string[];
  sideBySide: boolean;
  afterOnly: boolean;
  /** recorded on its own (ci#49), not run by hand */
  automatic: boolean;
  /** the commit the scenarios are recorded at */
  head?: string;
  /** for sift's automatic run: its CI run, "after" */
  afterRun?: string;
};

/**
 * Reads the workflow's inputs from the environment, refusing any it can't
 * pass on safely as arguments.
 */
export function parseInputs(env: Record<string, string | undefined>): Inputs {
  const pr = env.PR ?? '';
  if (!/^[1-9]\d*$/.test(pr)) throw new Error(`pr-gif: PR is the PR's number, not "${pr}"`);
  const scenarios = (env.SCENARIOS ?? '').split(/[\s,]/).filter(Boolean);
  for (const file of scenarios) {
    // A path in the app, never an option or a way out of it.
    if (!/^[\w][\w./-]*$/.test(file) || file.split('/').includes('..')) {
      throw new Error(`pr-gif: "${file}" isn't a scenario file in the app`);
    }
  }
  const flag = (name: string) => {
    const value = env[name] ?? 'false';
    if (value !== 'true' && value !== 'false') {
      throw new Error(`pr-gif: ${name} is "true" or "false", not "${value}"`);
    }
    return value === 'true';
  };
  const sideBySide = flag('SIDE_BY_SIDE');
  const afterOnly = flag('AFTER_ONLY');
  const automatic = flag('AUTOMATIC');
  if (sideBySide && afterOnly) throw new Error('pr-gif: side-by-side needs a before: drop after-only');
  if (automatic && (sideBySide || afterOnly)) {
    throw new Error('pr-gif: an automatic run records a separate before and after');
  }
  const head = env.HEAD_SHA || undefined;
  if (head !== undefined && !SHA.test(head)) {
    throw new Error(`pr-gif: HEAD_SHA is a full commit SHA, not "${head}"`);
  }
  const afterRun = env.AFTER_RUN || undefined;
  if (afterRun !== undefined && !/^[1-9]\d*$/.test(afterRun)) {
    throw new Error(`pr-gif: AFTER_RUN is a run's id, not "${afterRun}"`);
  }
  return { pr, scenarios, sideBySide, afterOnly, automatic, head, afterRun };
}

/**
 * cli.ts's command lines, one a run. Automatic web runs let "before" fail; sift's uses its CI run for "after", and
 * SCENARIOS holds names.
 *
 * @param source the app's `gif.source`
 * @param inputs
 */
export function recordRuns(
  source: 'web' | 'ci-videos',
  { pr, scenarios, sideBySide, afterOnly, automatic, head, afterRun }: Inputs,
): string[][] {
  const both = sideBySide ? ['--side-by-side'] : [];
  if (source === 'ci-videos' && automatic) {
    if (!head || !afterRun) {
      throw new Error('pr-gif: an automatic run of CI videos needs HEAD_SHA and AFTER_RUN');
    }
    if (scenarios.length === 0 || !scenarios.every(isName)) {
      throw new Error('pr-gif: name the scenarios the PR changes, as plain names');
    }
    return [[pr, '--out', OUT, '--after-run', afterRun, '--head', head, '--only', scenarios.join(',')]];
  }
  if (source === 'ci-videos') {
    if (scenarios.length > 0) {
      throw new Error("pr-gif: this app's CI records every scenario on the PR's run, so leave scenarios empty");
    }
    return [[pr, '--out', OUT, ...both, ...(afterOnly ? ['--no-before'] : [])]];
  }
  if (scenarios.length === 0) throw new Error('pr-gif: name the scenario files to record');
  return scenarios.map((file) => [
    file,
    ...both,
    ...(afterOnly ? ['--after-only'] : []),
    ...(automatic ? ['--before-may-fail'] : []),
  ]);
}

/** What record wrote in OUT/MANIFEST. */
export type Manifest = {
  pr: number;
  /** the commit the scenarios were recorded at */
  head: string;
  automatic: boolean;
  /** the scenarios with GIFs */
  recorded: string[];
  /** the ones without */
  failed: string[];
};

/**
 * The manifest as record writes it.
 */
export function writeManifest(manifest: Manifest) {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

// The artifact is untrusted: odd names, non-GIFs, files over 10 MB, and other PRs or commits are refused.

/** The artifact's manifest: the PR wrote it, so it must be exactly writeManifest's shape. */
export function readManifest(text: string | Buffer): Manifest {
  const fail = (why: string) => new Error(`pr-gif: ${OUT}/${MANIFEST} ${why}`);
  if (Buffer.byteLength(text) > MANIFEST_MAX_BYTES) throw fail('is over 64 KB');
  let value: unknown;
  try {
    value = JSON.parse(String(text));
  } catch {
    throw fail("isn't JSON");
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw fail("isn't an object");
  }
  const m = value as Record<string, unknown>;
  const keys = ['pr', 'head', 'automatic', 'recorded', 'failed'];
  if (Object.keys(m).some((k) => !keys.includes(k)) || keys.some((k) => !(k in m))) {
    throw fail(`must hold exactly ${keys.join(', ')}`);
  }
  if (!Number.isSafeInteger(m.pr) || (m.pr as number) < 1) {
    throw fail("'s pr isn't a PR number");
  }
  if (typeof m.head !== 'string' || !SHA.test(m.head)) throw fail("'s head isn't a commit SHA");
  if (typeof m.automatic !== 'boolean') throw fail("'s automatic isn't true or false");
  const names = (list: unknown) => Array.isArray(list) && list.every((n) => typeof n === 'string' && isName(n));
  if (!names(m.recorded) || !names(m.failed)) throw fail("'s lists aren't scenario names");
  return m as Manifest;
}

/**
 * An automatic attach's description edit: recorded blocks put in, failed ones marked "Not updated", blocks not in
 * `keep` dropped.
 */
export function automaticChange({
  scenarios,
  failed,
  keep,
  head,
  runUrl,
}: {
  scenarios: readonly Published[];
  failed: readonly string[];
  keep: string[] | null;
  head: string;
  runUrl: string;
}): (body: string) => string {
  return (body) => {
    let next = body;
    for (const s of scenarios) {
      const line = recordedLine(head, { automatic: true, noBefore: !s.before && !s.sideBySide });
      next = withBlock(next, s.name, `${line}\n\n${attachmentTable(s)}`);
    }
    for (const name of failed) {
      if (isAutomatic(next, name)) next = staleNote(next, name, staleText(head, runUrl));
    }
    if (keep) {
      for (const key of blockKeys(next)) {
        if (isAutomatic(next, key) && !keep.includes(key)) next = withoutBlock(next, key);
      }
    }
    return next;
  };
}

/**
 * Whether the file starts as a GIF does.
 */
function isGif(file: string) {
  const head = Buffer.alloc(6);
  const fd = openSync(file, 'r');
  try {
    readSync(fd, head, 0, 6, 0);
  } finally {
    closeSync(fd);
  }
  return /GIF8[79]a/.test(head.toString('latin1'));
}

/** GIFs in `cwd`/`dir` by scenario folder, sorted, as relative paths; folders with none are skipped. */
export function collectGifs(cwd: string, dir: string = OUT): Published[] {
  const from = path.join(cwd, dir);
  const found: Published[] = [];
  for (const name of readdirSync(from).sort()) {
    if (!statSync(path.join(from, name)).isDirectory()) continue;
    // The name goes into the description's markers (where `--` would end
    // the comment) and alt text.
    if (!/^\w[\w.-]*$/.test(name) || name.includes('--')) {
      throw new Error(`pr-gif: "${name}" isn't a scenario name that can go in a description`);
    }
    const names = gifNames(name);
    const at = (file: string) => {
      const local = path.join(from, name, file);
      try {
        if (!statSync(local).isFile()) return null;
      } catch {
        return null;
      }
      if (!isGif(local)) throw new Error(`pr-gif: ${dir}/${name}/${file} isn't a GIF`);
      const { size } = statSync(local);
      if (size > ATTACH_MAX_BYTES) {
        throw new Error(
          `pr-gif: ${dir}/${name}/${file} is ${(size / 1024 / 1024).toFixed(1)} MB, over the 10 MB GitHub attaches: record it narrower (a smaller width) or shorter`,
        );
      }
      return `${dir}/${name}/${file}`;
    };
    const entry = {
      name,
      before: at(names.before),
      after: at(names.after),
      sideBySide: at(names.side),
    };
    if (entry.before || entry.after || entry.sideBySide) found.push(entry);
  }
  return found;
}

/**
 * The attachment links in the scenario blocks; throws unless one per GIF. Never
 * fetches them, as they can 404 briefly (lib/attach.ts).
 */
export function attachmentLinks(body: string, scenarios: readonly Published[]) {
  const links = scenarios.flatMap(({ name }) => {
    const found = findBlock(body, name);
    return found ? attachmentLinksIn(body.slice(found.from, found.to)) : [];
  });
  const attached = shownFiles(scenarios).length;
  if (links.length !== attached) {
    throw new Error(
      `pr-gif: the description's blocks link ${links.length} attachment(s), not the ${attached} attached`,
    );
  }
  return links;
}

/**
 * Runs a command, returning what it printed; a failure throws.
 */
function output(command: string, args: readonly string[], cwd?: string) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) {
    throw new Error(
      `pr-gif: ${command} ${args.slice(0, 3).join(' ')} failed: ${(result.stderr || result.stdout || '').trim().slice(-500)}`,
    );
  }
  return result.stdout;
}

/**
 * The scenario folders in `dir` that hold a GIF, whatever their names.
 */
function folders(dir: string): Set<string> {
  if (!existsSync(dir)) return new Set<string>();
  return new Set(
    readdirSync(dir).filter((name) => {
      try {
        return statSync(path.join(dir, name)).isDirectory();
      } catch {
        return false;
      }
    }),
  );
}

/** What main is handed, for tests. */
export type Context = {
  env?: Record<string, string | undefined>;
  cwd?: string;
  /** runs cli.ts with these arguments, returning its exit code */
  run?: (args: string[]) => number;
  /** runs `gh api` with these arguments, returning what it printed */
  api?: (args: string[]) => string;
  /** runs git in the app's checkout, returning what it printed */
  git?: (args: string[]) => string;
  log?: (line: string) => void;
};

/** The web scenarios a PR changes. With `comments`, one whose change is comments alone is left out. */
function changedByPr(
  folder: string,
  { base, head, comments }: { base: string; head: string; comments: boolean },
  git: (args: string[]) => string,
): string[] {
  const from = git(['merge-base', base, head]).trim();
  const status = git(['diff', '--name-status', '--no-renames', '-z', from, head]);
  let changes = parseNameStatus(status);
  if (comments) {
    // A scenario whose change is comments alone records as it did (../comment-only/code.ts).
    const modified = new Set(
      git(['diff', '--name-only', '--diff-filter=M', '--no-renames', '-z', from, head]).split('\0'),
    );
    // This repo's TypeScript only: the checkout is the PR's.
    const api = typescriptFor();
    changes = changes.filter(({ file }) => !modified.has(file) || !onlyComments(git, api, from, head, file));
  }
  return changedScenarios(changes, folder, 'web');
}

/**
 * Outputs what to record. Without COMMENTS it also outputs `compare`, to run again with it.
 *
 * @param env EVENT_NAME, PR, SCENARIOS, SIDE_BY_SIDE, AFTER_ONLY; on pull_request BASE_SHA, HEAD_SHA, COMMENTS
 * @param git
 * @param log
 */
function changedStep(
  env: Record<string, string | undefined>,
  git: (args: string[]) => string,
  log: (line: string) => void,
) {
  if (env.EVENT_NAME !== 'pull_request') {
    const inputs = parseInputs(env);
    setOutputs(env, {
      pr: inputs.pr,
      scenarios: inputs.scenarios.join(' '),
      head: '',
      automatic: false,
      record: true,
    });
    log(`pr-gif: run by hand for #${inputs.pr}`);
    return 0;
  }
  const { pr } = parseInputs({ PR: env.PR });
  const base = env.BASE_SHA ?? '';
  const head = env.HEAD_SHA ?? '';
  if (!SHA.test(base) || !SHA.test(head)) {
    throw new Error("pr-gif: BASE_SHA and HEAD_SHA are the PR event's commit SHAs");
  }
  const settings = loadSettings(appRoot());
  const files =
    settings.source === 'web' && settings.scenarios
      ? changedByPr(settings.scenarios, { base, head, comments: Boolean(env.COMMENTS) }, git)
      : [];
  setOutputs(env, {
    pr,
    scenarios: files.join(' '),
    head,
    automatic: true,
    record: files.length > 0,
    ...(!env.COMMENTS && files.length > 0 && { compare: true }),
  });
  log(
    files.length > 0
      ? `pr-gif: #${pr} changes ${files.join(', ')}: recording them`
      : settings.source === 'web'
        ? `pr-gif: #${pr} changes no scenario in ${settings.scenarios ?? '(gif.scenarios unset)'}: nothing to record`
        : `pr-gif: this app's CI records its scenarios: pr-gif-attach.yml takes its run`,
  );
  return 0;
}

/**
 * How long one web scenario may take, both builds included. It only ends a hang, which held a runner until the
 * job's own 200 minutes. A recording takes up to about two minutes.
 */
export const SCENARIO_LIMIT_MS = 5 * 60_000;

/**
 * Runs a command, returning its exit code. One still going after `limitMs` fails, and its process group is
 * killed. Vite refuses a project's second preview, whatever its port.
 */
export function runLimited(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  limitMs: number | undefined,
  { stuck, spawn = spawnSync }: { stuck: () => void; spawn?: typeof spawnSync },
) {
  // its own process group, so the whole of it can be killed
  const options = { stdio: 'inherit', env, timeout: limitMs, killSignal: 'SIGKILL', detached: true } as const;
  const result = spawn(command, args, options);
  if (result.error && 'code' in result.error && result.error.code === 'ETIMEDOUT') {
    try {
      process.kill(-result.pid, 'SIGKILL');
    } catch {
      // nothing of it was left
    }
    stuck();
  }
  return result.status ?? 1;
}

// Runs cli.ts per scenario, or videos.ts once for sift (by hand, SCENARIOS must be empty). Every scenario
// records, even after failures, and what did is uploaded. A by-hand run attaches nothing after any failure.

/** Runs each recording, noting which scenarios it made and which runs failed. */
function runEach(
  runs: string[][],
  source: 'web' | 'ci-videos',
  { run, out }: { run: (args: string[]) => number; out: string },
) {
  const recorded: string[] = [];
  const failed: string[] = [];
  const failedRuns: string[] = [];
  for (const args of runs) {
    const before = folders(out);
    const status = run(args);
    // A helper module (cli.ts) is no scenario: it's neither recorded nor failed.
    if (status === HELPER_EXIT) continue;
    const ok = status === 0;
    if (!ok) failedRuns.push(must(args[0]));
    if (source === 'ci-videos') continue;
    const made = [...folders(out)].filter((name) => !before.has(name));
    const name = made[0] ?? fileScenarioName(must(args[0]));
    (ok ? recorded : failed).push(name);
  }
  return { recorded, failed, failedRuns };
}

function reportFailed(
  {
    source,
    automatic,
    failed,
    failedRuns,
  }: { source: 'web' | 'ci-videos'; automatic: boolean; failed: string[]; failedRuns: string[] },
  log: (line: string) => void,
) {
  // A web run is one scenario's file; sift's one run is the PR's number.
  const sift = failed.length > 0 ? failed : failedRuns;
  const which = (source === 'web' ? failedRuns : sift).join(', ');
  log(
    automatic
      ? `pr-gif: ${which} failed; what recorded will be attached, and the rest marked not updated`
      : `pr-gif: ${which} failed; nothing will be attached`,
  );
}

/**
 * The record step: records each scenario (recordRuns), then writes the
 * manifest. A web scenario's name is its folder's, the one cli.ts made
 * (a scenario may name itself), or else its file's.
 */
function recordStep(env: Record<string, string | undefined>, context: Context, log: (line: string) => void) {
  const root = appRoot();
  const { source } = loadSettings(root);
  const inputs = parseInputs(env);
  const runs = recordRuns(source, inputs);
  const cli = fileURLToPath(new URL('./cli.ts', import.meta.url));
  // videos.ts waits on the PR's own CI run, which has its job's limit
  const limit = source === 'web' ? SCENARIO_LIMIT_MS : undefined;
  const run =
    context.run ??
    ((args: string[]) =>
      runLimited(process.execPath, [cli, ...args], { ...env, APP_ROOT: root }, limit, {
        stuck: () =>
          log(`pr-gif: stopped ${args[0]}, still recording after ${SCENARIO_LIMIT_MS / 60_000} minutes: it is stuck`),
      }));
  const out = path.join(root, OUT);
  const { recorded, failed, failedRuns } = runEach(runs, source, { run, out });
  if (source === 'ci-videos') {
    // One run for every scenario: what it left is what recorded.
    const left = existsSync(out) ? collectGifs(root).map((s) => s.name) : [];
    recorded.push(...left);
    failed.push(...inputs.scenarios.filter((n) => !left.includes(n)));
  }
  const head = inputs.head ?? (context.git ?? ((args) => output('git', args, root)))(['rev-parse', 'HEAD']).trim();
  mkdirSync(out, { recursive: true });
  writeFileSync(
    path.join(out, MANIFEST),
    writeManifest({
      pr: Number(inputs.pr),
      head,
      automatic: inputs.automatic,
      recorded: recorded.filter(isName),
      failed: failed.filter(isName),
    }),
  );
  if (failedRuns.length > 0 || failed.length > 0) {
    reportFailed({ source, automatic: inputs.automatic, failed, failedRuns }, log);
    return 1;
  }
  return 0;
}

/** A by-hand run attaches all its GIFs. */
function handAttach(cwd: string, manifest: Manifest | null) {
  const scenarios = collectGifs(cwd);
  if (scenarios.length === 0) throw new Error(`pr-gif: no GIFs in ${OUT}/ to attach`);
  const line = manifest ? `${recordedLine(manifest.head)}\n\n` : '';
  const change = (body: string) => scenarios.reduce((b, s) => withBlock(b, s.name, line + attachmentTable(s)), body);
  return { scenarios, failed: [] as string[], change };
}

/** An automatic run attaches what its manifest says was recorded at `head`, and marks what failed. */
function automaticAttach({
  env,
  cwd,
  head,
  manifest,
  named,
  log,
}: {
  env: Record<string, string | undefined>;
  cwd: string;
  head: string | undefined;
  manifest: Manifest | null;
  named: string[];
  log: (line: string) => void;
}) {
  if (!head) throw new Error('pr-gif: an automatic attach needs HEAD_SHA, the commit checked');
  const record = env.RECORD === 'true';
  if (record && manifest) checkManifest(manifest, head);
  const scenarios =
    record && manifest && existsSync(path.join(cwd, OUT))
      ? collectGifs(cwd).filter((s) => manifest.recorded.includes(s.name))
      : [];
  const failed = failedScenarios(manifest, record ? named : [], scenarios);
  // Which blocks to keep comes from a manifest, or nothing recorded;
  // otherwise drop none.
  const none = record ? null : [];
  const keep = manifest ? [...manifest.recorded, ...manifest.failed] : none;
  const change = automaticChange({ scenarios, failed, keep, head, runUrl: env.RUN_URL ?? '' });
  if (record && !manifest) log(`pr-gif: the recording left no ${MANIFEST}: nothing to attach`);
  return { scenarios, failed, change };
}

function checkManifest(manifest: Manifest, head: string) {
  if (manifest.head !== head) {
    throw new Error(`pr-gif: the artifact was recorded at ${manifest.head.slice(0, 7)}, not ${head.slice(0, 7)}`);
  }
  if (!manifest.automatic) throw new Error("pr-gif: the artifact is a run by hand's");
}

/** The scenarios that should have a GIF and don't. Without a manifest, the ones `named` for recording. */
function failedScenarios(manifest: Manifest | null, named: string[], made: Published[]) {
  if (!manifest) return named.filter(isName);
  const attached = made.map((s) => s.name);
  return [...manifest.failed, ...manifest.recorded.filter((n) => !attached.includes(n))];
}

function summarize(
  file: string,
  { repo, pr, scenarios, failed }: { repo: string; pr: string; scenarios: Published[]; failed: string[] },
) {
  const link = `[#${pr}](https://github.com/${repo}/pull/${pr})`;
  const lines = [];
  if (scenarios.length > 0) {
    lines.push(`Attached the GIFs of ${scenarios.map((s) => `\`${s.name}\``).join(', ')} to ${link}.`);
  }
  if (failed.length > 0) {
    lines.push(`Not updated, as recording failed: ${failed.map((n) => `\`${n}\``).join(', ')}.`);
  }
  if (lines.length === 0) lines.push(`Brought ${link}'s GIF blocks up to date.`);
  appendFileSync(file, `${lines.join('\n')}\n`);
}

/**
 * A by-hand attach posts all GIFs. An automatic one checks the manifest, attaches and marks failures. It drops
 * automatic blocks of scenarios no longer changed, stops if the head moved, and fails if a scenario did.
 */
function attachStep(
  env: Record<string, string | undefined>,
  context: Context,
  cwd: string,
  log: (line: string) => void,
) {
  const {
    pr,
    automatic,
    head,
    scenarios: named,
  } = parseInputs({
    PR: env.PR,
    AUTOMATIC: env.AUTOMATIC,
    HEAD_SHA: env.HEAD_SHA,
    SCENARIOS: env.SCENARIOS,
  });
  const repo = env.GITHUB_REPOSITORY ?? '';
  if (!env.GH_TOKEN) {
    throw new Error(
      "pr-gif: no token to attach with: pass the app's BOT_PR_TOKEN as the workflow's bot-token secret (the Actions token can't attach)",
    );
  }
  const manifestFile = path.join(cwd, OUT, MANIFEST);
  const manifest = existsSync(manifestFile) ? readManifest(readFileSync(manifestFile)) : null;
  if (manifest && String(manifest.pr) !== pr) {
    throw new Error(`pr-gif: the artifact is #${manifest.pr}'s, not #${pr}'s`);
  }
  const { scenarios, failed, change } = automatic
    ? automaticAttach({ env, cwd, head, manifest, named, log })
    : handAttach(cwd, manifest);
  let body: string;
  try {
    body = attachToPr({
      repo,
      pr,
      cwd,
      scenarios,
      log,
      headSha: head,
      readToken: env.READ_TOKEN,
      change,
    });
  } catch (error) {
    if (!(error instanceof HeadMovedError)) throw error;
    log(error.message);
    return 0;
  }
  if (scenarios.length > 0) {
    // Called for its check, one link a GIF, which throws on any other count.
    attachmentLinks(body, scenarios);
    log(`pr-gif: the description links every attached GIF: https://github.com/${repo}/pull/${pr}`);
  }
  if (env.GITHUB_STEP_SUMMARY) summarize(env.GITHUB_STEP_SUMMARY, { repo, pr, scenarios, failed });
  if (failed.length > 0) {
    log(`pr-gif: not updated, as recording failed: ${failed.join(', ')}`);
    return 1;
  }
  return 0;
}

/**
 * Runs one step; returns its exit code.
 */
export function main(argv: readonly string[], context: Context = {}) {
  const { env = process.env, cwd = process.cwd(), log = console.log } = context;
  const [step] = argv;
  if (step === 'source') {
    const { source } = loadSettings(appRoot());
    log(`gif.source: ${source}`);
    setOutputs(env, { source });
    return 0;
  }
  if (step === 'changed') {
    return changedStep(env, context.git ?? ((args) => output('git', args, appRoot())), log);
  }
  if (step === 'check') {
    return checkStep(env, context.api ?? ((args) => output('gh', ['api', ...args])), log);
  }
  if (step === 'record') return recordStep(env, context, log);
  if (step === 'attach') return attachStep(env, context, cwd, log);
  throw new Error('usage: node gif/workflow.ts source | changed | record | check | attach');
}

/** Runs main, keeping its exit code; a failure becomes its message, cause's, and exit 1. */
export async function runEntry(
  argv: readonly string[],
  run: (argv: readonly string[]) => number | Promise<number> = main,
) {
  try {
    process.exitCode = await run(argv);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    if (error instanceof Error && error.cause instanceof Error) console.error(error.cause.message);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await runEntry(process.argv.slice(2));
}
