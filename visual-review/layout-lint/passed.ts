// Skips the layout lint on a screen main already passed (ci#437). Its fingerprint covers the build,
// the lint and the frozen page. A main run never skips. Records travel with the visual shots.
//
// What only the live page holds (a field's typed value) isn't in the fingerprint.
//
//   node passed.ts fetch   (off the default branch: names main's list in LAYOUT_LINT_PASSED)

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { isMain } from '../../lib/entry.ts';

/** The artifact main's runs keep their list in (visual-shots/action.yml). */
export const ARTIFACT = 'layout-passed';
/** The list's file in that artifact (visual-shots/shots.ts). */
export const LIST = 'passed.txt';
// Functions, not constants: a mutation test can only change what runs inside a test.

/** A record's or a list's well-formed lines. */
export function linesOf(text: string): string[] {
  return text.match(/^(passed|skipped) [0-9a-f]{64}$/gm) ?? [];
}

function sha(data: string | Buffer) {
  return createHash('sha256').update(data).digest('hex');
}

/**
 * Built text without its build stamps. Those are quoted hex ids, Sentry's debug ids and the hashes
 * in asset names. A changed file still changes its own hash.
 */
export function unstamped(text: string) {
  return text
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, 'UUID')
    .replace(/(["'`])[0-9a-f]{12,64}\1/g, '$1HEX$1')
    .replace(/(?<=\w)-[\w-]{8}(?=\.(?:js|mjs|css|json|woff2?|png|jpg|webp|svg)\b)/g, '-HASH');
}

/** The page without the ids React numbers as it goes, which differ between runs of the same code. */
export function evened(html: string) {
  return html.replace(/_r_[0-9a-z]+_/g, '_r_');
}

/** Every file under `dir` that `wanted` takes, as `name hash` lines in a set order. */
function hashes(dir: string, wanted: (name: string) => boolean): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .map((file) => ({ file, name: path.relative(dir, file).split(path.sep).join('/') }))
    .filter(({ name }) => wanted(name))
    .map(({ file, name }) => {
      const data = readFileSync(file);
      const text = /\.(?:js|mjs|css|html|json|webmanifest)$/.test(name);
      return `${unstamped(name)} ${sha(text ? unstamped(data.toString('utf8')) : data)}`;
    })
    .sort();
}

/**
 * What every screen of a run shares. That is the built app (`dist`, maps aside), its lockfile, the
 * lint and the runner image. Null when the app has no build to read.
 */
export function buildKey(
  root: string,
  ci: string,
  env: Record<string, string | undefined> = process.env,
): string | null {
  const dist = path.join(root, 'dist');
  const lock = path.join(root, 'package-lock.json');
  if (!existsSync(dist) || !existsSync(lock)) return null;
  const code = (name: string) => !name.endsWith('.test.ts');
  return sha(
    JSON.stringify([
      hashes(dist, (name) => !name.endsWith('.map')),
      sha(readFileSync(lock)),
      hashes(path.join(ci, 'visual-review/layout-lint'), code),
      hashes(path.join(ci, 'lib'), code),
      sha(readFileSync(path.join(ci, 'package-lock.json'))),
      env.ImageOS ?? '',
      env.ImageVersion ?? '',
    ]),
  );
}

/** A screen as the lint is about to measure it. */
export type Shown = { html: string; width: number; height: number; dark: boolean };

/** Which screens may be skipped, and the record of what was done with each. */
export type Gate = {
  key: (screen: Shown) => string;
  passed: (key: string) => boolean;
  record: (verb: 'passed' | 'skipped', key: string) => void;
};

const builds = new Map<string, string | null>();

/**
 * This process's gate, or null when there is nothing to record to (LAYOUT_LINT_RECORD) or no build.
 * Without a list (LAYOUT_LINT_PASSED, or a file that isn't there) no screen counts as passed.
 */
export function gate(
  env: Record<string, string | undefined> = process.env,
  root: string = process.cwd(),
  ci: string = path.join(import.meta.dirname, '../..'),
): Gate | null {
  const record = env.LAYOUT_LINT_RECORD;
  if (!record) return null;
  const id = `${root}\n${ci}`;
  if (!builds.has(id)) builds.set(id, buildKey(root, ci, env));
  const build = builds.get(id);
  if (!build) return null;
  const list = env.LAYOUT_LINT_PASSED;
  const listed = list && existsSync(list) ? readFileSync(list, 'utf8') : '';
  const known = new Set(linesOf(listed).map((line) => line.slice(-64)));
  return {
    key: (s) => sha(JSON.stringify([build, s.width, s.height, s.dark, evened(s.html)])),
    passed: (key) => known.has(key),
    record: (verb, key) => {
      const dir = path.resolve(root, record);
      mkdirSync(dir, { recursive: true });
      appendFileSync(path.join(dir, `${process.pid}.txt`), `${verb} ${key}\n`);
    },
  };
}

type Listed = {
  artifacts: {
    expired: boolean;
    workflow_run?: { id: number; head_branch: string; repository_id: number; head_repository_id: number };
  }[];
};

/** Runs `gh`, returning its output. */
export type Gh = (args: string[]) => string;

function realGh(args: string[]) {
  return execFileSync('gh', args, { encoding: 'utf8', timeout: 120_000 }).trim();
}

/**
 * Off the default branch, downloads the list its newest run kept and names it for the lint. Says
 * what it did. Without a list every screen is linted.
 */
export function fetchList(env: Record<string, string | undefined>, gh: Gh = realGh): string {
  const { GITHUB_REPOSITORY: repo, GITHUB_REF_NAME: ref, DEFAULT_BRANCH: main, RUNNER_TEMP: temp } = env;
  if (!repo || !main || !temp || !env.GITHUB_ENV || ref === main) return 'the layout lint checks every screen';
  try {
    const listed = JSON.parse(gh(['api', `repos/${repo}/actions/artifacts?name=${ARTIFACT}&per_page=30`])) as Listed;
    // the default branch's own runs: a fork's branch may share its name
    const run = listed.artifacts.find(
      (a) =>
        !a.expired &&
        a.workflow_run?.head_branch === main &&
        a.workflow_run.head_repository_id === a.workflow_run.repository_id,
    )?.workflow_run;
    if (!run) return `no run of ${main} kept a list, so the layout lint checks every screen`;
    const dir = path.join(temp, ARTIFACT);
    gh(['run', 'download', String(run.id), '-n', ARTIFACT, '-D', dir, '-R', repo]);
    appendFileSync(env.GITHUB_ENV, `LAYOUT_LINT_PASSED=${path.join(dir, LIST)}\n`);
    return `the layout lint skips the unchanged screens that run ${run.id} passed`;
  } catch (error) {
    // A missing list costs only time, so a note is enough. gh's HTTP status is on a later line.
    const why = (error as Error).message.split('\n').filter(Boolean).join('; ');
    return `::notice::main's passed screens weren't read, so the layout lint checks every screen: ${why}`;
  }
}

if (isMain(import.meta.url)) {
  if (process.argv[2] !== 'fetch') throw new Error('usage: passed.ts fetch');
  console.log(fetchList(process.env));
}
