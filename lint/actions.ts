// Lints this repo's composite actions and reusable workflows, and an app's calls into them. A merge
// here reaches all three apps, unchecked otherwise. actionlint skips action.yml, tests skip YAML,
// and actions first run on main.
//
//     node lint/actions.ts              this repo's action.yml files and workflows
//     node lint/actions.ts --app <dir>  also every call an app's workflows make
//                                        into this repo (CI's "Against <app>")
//
// PR GIF callers also meet lint/gif-callers.ts's rules. Exits 1 on problems.

import { existsSync, globSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { lintGifCallers, stepsOf, triggers } from './gif-callers.ts';
import { isMain } from '../lib/entry.ts';
import { must } from '../lib/must.ts';

export type Doc = Record<string, unknown>;
export type Target = { inputs: Map<string, boolean>; secrets: Map<string, boolean> | null };
/**
 * This repo's files, as the path checks see them. `exists` takes a `/`-separated path from the
 * repo's root. `glob` lists what a pattern matches.
 */
export type Tree = { exists: (file: string) => boolean; glob: (pattern: string) => string[] };

const EXPRESSION = /\$\{\{([\s\S]*?)\}\}/g;
const OWN = /^jbhirsh\/ci\/(.[^@]*)@.+$/i;

const isObject = (value: unknown) => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Every `${{ }}` expression in a value, however deep.
 */
export function expressions(value: unknown): string[] {
  if (typeof value === 'string') return [...value.matchAll(EXPRESSION)].map((m) => must(m[1]));
  if (Array.isArray(value)) return value.flatMap(expressions);
  if (isObject(value)) return Object.values(value as Doc).flatMap(expressions);
  return [];
}

/** A context and the name taken from it, where the context is no property of something else. */
const CONTEXT_NAME = /(?<![\w.])(\w+)\.([\w-]+)/g;

/**
 * The names an expression takes from a context (`inputs`, `steps`, …), not
 * counting a property of something else (`github.event.inputs.x`).
 */
export function names(expression: string, context: string) {
  return [...expression.matchAll(CONTEXT_NAME)].filter((m) => m[1] === context).map((m) => m[2]);
}

/**
 * The path a `uses:` names in this repo, or null for anything else.
 */
export function ownPath(uses: unknown) {
  if (typeof uses !== 'string') return null;
  const match = OWN.exec(uses);
  return match ? match[1] : null;
}

/** A shell word that globs: `*`, `?`, `[…]` or `{…}`. */
const GLOB = /[*?[{]/;

/** A script by its extension, or a glob's braces of extensions. */
const SCRIPT = /\.(?:[cm]?[jt]s|\{[\w,]+\})$/;

/**
 * A glob of this repo's scripts: `.mjs`, `.cjs` or TypeScript. Not `.js`: such a glob names a
 * build's output (an app's `dist/assets/*.js`).
 */
const SCRIPT_GLOB = /\.(?:[cm]js|[cm]?ts|\{[\w,]+\})$/;

/** `${{ github.action_path }}`, as the runner writes it into a value. */
const ACTION_PATH_EXPRESSION = /^\$\{\{\s*github\.action_path\s*\}\}((?:\/[^\s"'`]*)?)$/;

/** The characters that end a path in a shell line. */
const PATH_TAIL = String.raw`((?:/(?:[^\s"'\`;|&()<>$\{\}]|\{[\w.,/*-]*\})*)?)`;

/** A variable or `github.action_path` in a shell line, and the path after it. */
const VARIABLE_PATH = new RegExp(
  String.raw`\$(?:\{(\w+)\}|(\w+)|\{\{\s*github\.action_path\s*\}\})["']?${PATH_TAIL}`,
  'g',
);

/**
 * The paths a value builds on an action's folder: text and folder-relative path (`''` for itself).
 * `vars` adds `$VAR/x` to the `GITHUB_ACTION_PATH` forms.
 *
 * @param text
 * @param vars a variable's name, and its path from the folder
 */
export function actionPaths(text: string, vars: Map<string, string> = new Map()): { token: string; path: string }[] {
  const bases = new Map([['GITHUB_ACTION_PATH', ''], ...vars]);
  return [...text.matchAll(VARIABLE_PATH)].flatMap((m) => {
    const name = m[1] ?? m[2];
    // The braced action_path form names no variable: the folder itself.
    const base = name === undefined ? '' : bases.get(name);
    return base === undefined ? [] : [{ token: m[0], path: base + m[3] }];
  });
}

/** The node options that take the next word as their value. */
const VALUE_FLAGS = new Set([
  '-r',
  '--require',
  '--import',
  '--loader',
  '--experimental-loader',
  '--env-file',
  '-C',
  '--conditions',
  '--input-type',
  '--test-reporter',
  '--test-reporter-destination',
  '--test-name-pattern',
  '--watch-path',
  '--title',
]);

/** The node options whose value is a module it loads, checked as a script is. */
const MODULE_FLAGS = new Set(['-r', '--require', '--import', '--loader', '--experimental-loader']);

/** `line` with each quoted run that holds a space blanked: its words are data, not commands. */
function blankQuoted(line: string): string {
  let out = '';
  for (let i = 0; i < line.length; i++) {
    const quote = line.charAt(i);
    const end = quote === '"' || quote === "'" ? line.indexOf(quote, i + 1) : -1;
    if (end !== -1 && /\s/.test(line.slice(i + 1, end))) {
      out += ' ';
      i = end;
    } else out += quote;
  }
  return out;
}

/**
 * A run line as the shell reads its words. Comments, heredoc bodies and quoted text holding a space
 * (an echo's message) are left out.
 */
function shellText(run: string) {
  let text = '';
  let heredoc: string | null = null;
  for (const line of run.split('\n')) {
    if (heredoc !== null) {
      if (line.trim() === heredoc) heredoc = null;
      continue;
    }
    const kept = blankQuoted(line).replace(/(^|\s)#.*/, '$1');
    const opens = /<<-?\s*['"]?(\w+)/.exec(kept);
    if (opens) heredoc = must(opens[1]);
    text += `${kept}\n`;
  }
  return text;
}

/** The node options after which no script is named. */
const NO_SCRIPT = new Set(['-e', '--eval', '-p', '--print', '-v', '--version', '-h', '--help']);

/**
 * The scripts a shell `run:` line names, as written: what `node` runs or loads, and globs of
 * scripts. A word keeps any `$` it holds, for the caller to skip. `${{ github.workspace }}` reads
 * as `$GITHUB_WORKSPACE`.
 */
export function scriptsIn(run: string): string[] {
  const words = shellText(
    run
      // An expression is one word: the workspace's as the shell names it.
      // Any other becomes a variable, which leaves its path unchecked.
      .replace(/\$\{\{\s*github\.workspace\s*\}\}/g, '$GITHUB_WORKSPACE')
      .replace(/\$\{\{[\s\S]*?\}\}/g, '$EXPRESSION'),
  )
    .split(/[\s;|&()<>]/)
    .map((word) => word.replace(/\\$/, '').replace(/^["']+|(?<!["'])["']+$/g, ''))
    .filter(Boolean);
  const found: Set<string> = new Set();
  const add = (word: string | undefined) => {
    if (word !== undefined && (word.includes('/') || SCRIPT.test(word))) found.add(word);
  };
  words.forEach((word, i) => {
    if (GLOB.test(word) && SCRIPT_GLOB.test(word)) found.add(word);
    if (word !== 'node') return;
    let j = i + 1;
    while (j < words.length && must(words[j]).startsWith('-')) {
      if (NO_SCRIPT.has(must(words[j]))) return;
      if (MODULE_FLAGS.has(must(words[j]))) add(words[j + 1]);
      j += VALUE_FLAGS.has(must(words[j])) ? 2 : 1;
    }
    add(words[j]);
  });
  return [...found];
}

/**
 * What's wrong with a path into this repo, or null. It may leave the repo, or name nothing there.
 *
 * @param where
 * @param token the text that names it
 * @param file the path from the repo's root
 * @param tree
 */
function missing(where: string, token: string, file: string, tree: Tree) {
  const normal = path.posix.normalize(file);
  if (normal === '..' || normal.startsWith('../')) return `${where}: ${token}: leaves this repo (${normal})`;
  if (GLOB.test(normal)) {
    return tree.glob(normal).length > 0 ? null : `${where}: ${token}: nothing in this repo matches ${normal}`;
  }
  return tree.exists(normal) ? null : `${where}: ${token}: no ${normal} in this repo`;
}

/** Problems in an action's name, its description and its inputs' descriptions. */
function headerErrors(file: string, action: Doc): string[] {
  const errors: string[] = [];
  for (const key of ['name', 'description']) {
    if (typeof action[key] !== 'string') errors.push(`${file}: no ${key}`);
  }
  const described: [string, unknown][] = [
    ['description', action.description],
    ...Object.entries(isObject(action.inputs) ? (action.inputs as Doc) : {}).map(([name, input]): [string, unknown] => [
      `input ${name}'s description`,
      isObject(input) ? (input as Doc).description : undefined,
    ]),
  ];
  for (const [what, text] of described) {
    if (expressions(text).length > 0) {
      errors.push(`${file}: ${what} holds \${{ }}, which the runner evaluates; write it without`);
    }
  }
  return errors;
}

/** Problems in what one of a step's expressions reads. */
function expressionErrors(where: string, expression: string, { inputs, ids }: Declared): string[] {
  const errors: string[] = [];
  for (const name of names(expression, 'inputs')) {
    if (!inputs.has(must(name))) errors.push(`${where}: inputs.${name} is not declared`);
  }
  for (const name of names(expression, 'steps')) {
    if (!ids.has(name)) errors.push(`${where}: steps.${name} is not an earlier step`);
  }
  if (names(expression, 'secrets').length > 0) {
    errors.push(`${where}: secrets are out of reach in an action; take them as inputs`);
  }
  return errors;
}

/** What a step may read. */
type Declared = { inputs: Set<string>; ids: Set<unknown> };

/** Problems in what one step says: its shell, its timeout, and the inputs, steps and secrets it reads. */
function stepErrors(where: string, step: Doc, { inputs, ids }: Declared): string[] {
  const errors: string[] = [];
  if ('run' in step && typeof step.shell !== 'string') errors.push(`${where}: run without shell`);
  if ('timeout-minutes' in step) errors.push(`${where}: timeout-minutes is not allowed in a composite step`);
  for (const expression of expressions(step)) {
    errors.push(...expressionErrors(where, expression, { inputs, ids }));
  }
  return errors;
}

/** A problem when a step's `uses` points into this repo at nothing. */
function targetErrors(where: string, step: Doc, exists: (target: string) => boolean): string[] {
  const target = ownPath(step.uses);
  if (target === null || exists(must(target))) return [];
  return [`${where}: ${String(step.uses)} names nothing here`];
}

/** Outputs that read a step which isn't there. */
function outputErrors(file: string, action: Doc, ids: Set<unknown>): string[] {
  if (!isObject(action.outputs)) return [];
  const errors: string[] = [];
  for (const [name, output] of Object.entries(action.outputs as Doc)) {
    for (const expression of expressions(output)) {
      for (const id of names(expression, 'steps')) {
        if (!ids.has(id)) errors.push(`${file}: output ${name} reads steps.${id}, which no step has`);
      }
    }
  }
  return errors;
}

/**
 * Problems in one action.yml.
 *
 * @param file its path from this repo's root
 * @param doc
 * @param exists
 * @param tree
 */
export function lintAction(file: string, doc: unknown, exists: (target: string) => boolean, tree: Tree): string[] {
  if (!isObject(doc)) return [`${file}: not a YAML mapping`];
  // An action must be composite, and each `run` step must say its `shell`. Composite steps can't
  // take `timeout-minutes`. No `${{ }}` in descriptions: the runner evaluates them at load. One it
  // can't evaluate (`cancelled()`) fails every job using the action.
  const action = doc as Doc;
  const errors = headerErrors(file, action);
  const runs = isObject(action.runs) ? (action.runs as Doc) : {};
  if (runs.using !== 'composite') errors.push(`${file}: runs.using must be composite`);
  const steps = Array.isArray(runs.steps) ? runs.steps : [];
  if (steps.length === 0) errors.push(`${file}: no steps`);
  const inputs = new Set(Object.keys(isObject(action.inputs) ? (action.inputs as Doc) : {}));
  const ids: Set<unknown> = new Set();
  steps.forEach((raw: unknown, i: number) => {
    const step = isObject(raw) ? (raw as Doc) : {};
    const where = `${file}: step ${i + 1}${typeof step.name === 'string' ? ` (${step.name})` : ''}`;
    errors.push(...stepErrors(where, step, { inputs, ids }), ...targetErrors(where, step, exists));
    errors.push(...lintActionPaths(where, path.posix.dirname(file), step, tree));
    ids.add(step.id);
  });
  errors.push(...outputErrors(file, action, ids));
  return errors;
}

/**
 * Problems in one step's paths on its action's folder. Reads `run`, `with` and `env`. A variable
 * `env` sets to such a path (as review's `CI_DIR`) counts in `run`.
 *
 * @param where
 * @param dir the action's folder, from this repo's root
 * @param step
 * @param tree
 */
function lintActionPaths(where: string, dir: string, step: Doc, tree: Tree) {
  const env = isObject(step.env) ? (step.env as Doc) : {};
  const vars: Map<string, string> = new Map();
  for (const [name, value] of Object.entries(env)) {
    const match = ACTION_PATH_EXPRESSION.exec(String(value).trim());
    if (match) vars.set(name, must(match[1]));
  }
  const texts = [step.run, ...Object.values(isObject(step.with) ? (step.with as Doc) : {}), ...Object.values(env)];
  const errors: string[] = [];
  for (const text of texts) {
    if (typeof text !== 'string') continue;
    for (const { token, path: rel } of actionPaths(text, vars)) {
      const problem = missing(where, token, path.posix.join(dir, rel || '.'), tree);
      if (problem !== null && !errors.includes(problem)) errors.push(problem);
    }
  }
  return errors;
}

/**
 * What a caller may pass an action or reusable workflow. Each input or secret says whether it's
 * required with no default.
 */
export function targetOf(doc: unknown): Target | null {
  if (!isObject(doc)) return null;
  const d = doc as Doc;
  const table = (declared: unknown) =>
    new Map(
      Object.entries(isObject(declared) ? (declared as Doc) : {}).map(([name, spec]) => {
        const s = isObject(spec) ? (spec as Doc) : {};
        return [name, s.required === true && !('default' in s)];
      }),
    );
  if (isObject(d.runs)) return { inputs: table(d.inputs), secrets: null };
  const on = isObject(d.on) ? (d.on as Doc) : {};
  // `workflow_call:` with nothing under it (no inputs) parses as null.
  if (!('workflow_call' in on)) return null;
  const call = isObject(on.workflow_call) ? (on.workflow_call as Doc) : {};
  return { inputs: table(call.inputs), secrets: table(call.secrets) };
}

/**
 * Problems in what one `uses:` passes its target.
 *
 * @param where
 * @param target
 * @param given `with:`
 * @param secrets `secrets:`, for a reusable workflow
 */
export function lintCall(where: string, target: Target, given: unknown, secrets?: unknown) {
  const errors: string[] = [];
  const check = (declared: Map<string, boolean>, passed: unknown, kind: string) => {
    const keys = Object.keys(isObject(passed) ? (passed as Doc) : {});
    for (const key of keys) if (!declared.has(key)) errors.push(`${where}: passes undeclared ${kind} ${key}`);
    for (const [name, required] of declared) {
      if (required && !keys.includes(name)) errors.push(`${where}: misses required ${kind} ${name}`);
    }
  };
  check(target.inputs, given, 'input');
  if (target.secrets && secrets !== 'inherit') check(target.secrets, secrets, 'secret');
  return errors;
}

/**
 * Problems in one workflow: dangling references into this repo, and calls that don't fit.
 *
 * @param file
 * @param doc
 * @param resolve
 * @param appNames the names of the workflows beside it, for the PR GIF attach
 *   caller's check. Null leaves PR GIF callers unchecked.
 */
export function lintWorkflow(
  file: string,
  doc: unknown,
  resolve: (target: string) => Target | null,
  appNames: Set<string> | null = null,
): string[] {
  if (!isObject(doc)) return [`${file}: not a YAML mapping`];
  const jobs = isObject((doc as Doc).jobs) ? ((doc as Doc).jobs as Doc) : {};
  const errors: string[] = appNames ? lintGifCallers(file, doc as Doc, appNames) : [];
  for (const [id, raw] of Object.entries(jobs)) {
    const job = isObject(raw) ? (raw as Doc) : {};
    const calls: [string, Doc][] = [[`${file}: job ${id}`, job]];
    stepsOf(job).forEach((step, i) => {
      calls.push([`${file}: job ${id} step ${i + 1}`, step]);
    });
    for (const [where, call] of calls) {
      const own = ownPath(call.uses);
      if (own === null) continue;
      const target = resolve(must(own));
      if (target === null) errors.push(`${where}: ${String(call.uses)} names nothing here`);
      else errors.push(...lintCall(where, target, call.with, call.secrets));
    }
  }
  return errors;
}

/** The workspace's own path in a `run:` line, as a shell or the runner writes it. */
const WORKSPACE = /^(?:\$GITHUB_WORKSPACE|\$\{GITHUB_WORKSPACE\})\//;

/**
 * A path in the job's workspace (`.` for the workspace itself).
 */
const inWorkspace = (...parts: string[]) => path.posix.normalize(path.posix.join(...parts));

/** What one step names in the workspace: `[what it says, the path]`. */
function namedBy(step: Doc, jobDir: string): [string, string][] {
  const named: [string, string][] = [];
  if (typeof step.uses === 'string' && step.uses.startsWith('./')) {
    named.push([`uses ${step.uses}`, `${inWorkspace(step.uses)}/action.yml`]);
  }
  const stepDir = step['working-directory'];
  const dir = typeof stepDir === 'string' ? stepDir : jobDir;
  if (typeof step.run === 'string') named.push(...scriptPaths(step.run, dir));
  return named;
}

/** The workspace paths of the scripts a `run` names. */
function scriptPaths(text: string, dir: string): [string, string][] {
  // After a `cd`, a relative path is from wherever it went.
  const anchored = !dir.includes('$') && !dir.startsWith('/') && !/(^|[\s;&|(])cd\s/.test(text);
  const named: [string, string][] = [];
  for (const script of scriptsIn(text)) {
    const rest = script.replace(WORKSPACE, '');
    if (rest !== script) {
      if (!rest.includes('$')) named.push([`runs ${script}`, inWorkspace(rest)]);
    } else if (!script.includes('$') && !script.startsWith('/') && anchored) {
      named.push([`runs ${script}`, inWorkspace(dir, script)]);
    }
  }
  return named;
}

/** The keys that give a step something to do. */
const ACTS = ['run', 'uses', 'wait', 'wait-all', 'cancel'];

/**
 * Bad paths in one of this repo's workflows, and steps with nothing to do. A
 * moved script then fails its own PR, not an app's job after the merge (ci#155).
 *
 * @param file the workflow's path from this repo's root
 * @param doc
 * @param tree
 */
export function lintScripts(file: string, doc: unknown, tree: Tree): string[] {
  if (!isObject(doc)) return [];
  const workflow = doc as Doc;
  const on = workflow.on;
  // A reusable workflow's plain checkout is its caller's repo.
  const reusable =
    on === 'workflow_call' ||
    (Array.isArray(on) && on.includes('workflow_call')) ||
    (isObject(on) && 'workflow_call' in (on as Doc));
  const workingDirectory = (defaults: unknown) => {
    const run = isObject(defaults) ? (defaults as Doc).run : undefined;
    const dir = isObject(run) ? (run as Doc)['working-directory'] : undefined;
    return typeof dir === 'string' ? dir : undefined;
  };
  const jobs = isObject(workflow.jobs) ? (workflow.jobs as Doc) : {};
  const errors: string[] = [];
  for (const [id, raw] of Object.entries(jobs)) {
    const job = isObject(raw) ? (raw as Doc) : {};
    if (typeof job.uses === 'string' && job.uses.startsWith('./')) {
      const problem = missing(`${file}: job ${id}`, `uses ${job.uses}`, job.uses, tree);
      if (problem) errors.push(problem);
    }
    const steps = stepsOf(job);
    // Where each checkout puts its repo, and whether it's this one.
    const checkouts = steps
      .filter((step) => typeof step.uses === 'string' && /^actions\/checkout@/.test(step.uses))
      .map((step) => {
        const given = isObject(step.with) ? (step.with as Doc) : {};
        const repository = given.repository as string | undefined;
        return {
          dir: inWorkspace(typeof given.path === 'string' ? given.path : '.'),
          mine: repository === undefined ? !reusable : /^jbhirsh\/ci$/i.test(String(repository)),
        };
      })
      .filter((checkout) => !checkout.dir.includes('$'))
      .sort((a, b) => b.dir.length - a.dir.length);
    /**
     * A workspace path's path in this repo, or null when no checkout of
     * this repo holds it.
     */
    const inRepo = (at: string) => {
      const holder = checkouts.find(({ dir }) => dir === '.' || at === dir || at.startsWith(`${dir}/`));
      if (!holder?.mine) return null;
      // The checkout's own folder slices to '', the repo's root.
      return holder.dir === '.' ? at : at.slice(holder.dir.length + 1);
    };
    const jobDir = workingDirectory(job.defaults) ?? workingDirectory(workflow.defaults) ?? '.';
    steps.forEach((step, i) => {
      const where = `${file}: job ${id} step ${i + 1}${typeof step.name === 'string' ? ` (${step.name})` : ''}`;
      // actionlint's message for this is ignored in ci.yml, for `parallel:`.
      if (!ACTS.some((key) => step[key] !== undefined)) errors.push(`${where}: has neither run nor uses`);
      const named = namedBy(step, jobDir);
      for (const [token, at] of named) {
        const rel = inRepo(at);
        const problem = rel === null ? null : missing(where, token, rel, tree);
        if (problem) errors.push(problem);
      }
    });
  }
  return errors;
}

/**
 * The files of a checkout, as the path checks read them.
 */
export function treeAt(root: string): Tree {
  return {
    exists: (file) => existsSync(path.join(root, file)),
    glob: (pattern) =>
      globSync(pattern, {
        cwd: root,
        exclude: (name: string) => name === 'node_modules',
      }),
  };
}

/**
 * The YAML files under a folder, skipping node_modules and dot folders other
 * than .github.
 */
function files(dir: string, keep: (name: string) => boolean): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || (entry.name.startsWith('.') && entry.name !== '.github')) return [];
      return files(full, keep);
    }
    return keep(entry.name) ? [full] : [];
  });
}

/** Reads YAML files, each once however many steps use it. Null for one that isn't there. */
function reader() {
  const known = new Map<string, unknown>();
  return (file: string) => {
    if (!known.has(file)) known.set(file, existsSync(file) ? parse(readFileSync(file, 'utf8')) : null);
    return known.get(file);
  };
}

/**
 * What a `jbhirsh/ci/<path>` reference names in a checkout of this repo: an
 * action's folder or a workflow file, or null. The sync's tests lint
 * the workflows it writes with it (sync/content.test.ts).
 *
 * @param root this repo's checkout
 * @param read gives a file's YAML
 */
export function targetsIn(root: string, read = reader()): (target: string) => Target | null {
  return (target) =>
    targetOf(read(target.endsWith('.yml') ? path.join(root, target) : path.join(root, target, 'action.yml')));
}

/**
 * Lints this repo, and an app's workflows when given one.
 *
 * @param root this repo's checkout
 * @param app an app's checkout
 */
export function main(root: string, app: string | null) {
  const read = reader();
  const resolve = targetsIn(root, read);
  const tree = treeAt(root);
  const exists = (target: string) => resolve(target) !== null;
  const rel = (base: string, file: string) => path.relative(base, file);
  const errors: string[] = [];
  for (const file of files(root, (name) => name === 'action.yml')) {
    errors.push(...lintAction(rel(root, file), read(file), exists, tree));
  }
  const workflows = (base: string) => {
    const dir = path.join(base, '.github', 'workflows');
    return existsSync(dir) ? files(dir, (name) => /\.ya?ml$/.test(name)) : [];
  };
  // The names a workflow_run can wait for (no `name:` means its path). A `workflow_call`-only
  // workflow never wakes one. Counting pr-gif.yml ("PR GIFs") would pass a caller whose
  // recording workflow is gone (ci#176).
  const named = (base: string) => {
    const docs = workflows(base).map((file) => [file, read(file) as Doc | null] as const);
    const runs = docs.filter(([, doc]) => {
      const on = isObject(doc) ? triggers(doc as Doc) : new Set<string>();
      return !(on.size === 1 && on.has('workflow_call'));
    });
    const names = new Set(runs.map(([file, doc]) => String((doc?.name as string | undefined) ?? rel(base, file))));
    return { docs, names };
  };
  // This repo's own PR GIF callers meet the apps' rules too (ci#176),
  // with this repo's workflow names. App workflows skip the script path checks.
  const own = named(root);
  for (const [file, doc] of own.docs) {
    errors.push(...lintWorkflow(rel(root, file), doc, resolve, own.names), ...lintScripts(rel(root, file), doc, tree));
  }
  if (app) {
    const theirs = named(app);
    for (const [file, doc] of theirs.docs) {
      errors.push(...lintWorkflow(rel(app, file), doc, resolve, theirs.names));
    }
  }
  return errors;
}

/* c8 ignore start: the CLI's lines, run by CI */
if (isMain(import.meta.url)) {
  const flag = process.argv.indexOf('--app');
  const app = flag === -1 ? null : path.resolve(must(process.argv[flag + 1]));
  const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
  const errors = main(root, app);
  for (const error of errors) console.error(error);
  console.log(errors.length === 0 ? 'actions: no problems' : `actions: ${errors.length} problem(s)`);
  process.exitCode = errors.length === 0 ? 0 : 1;
}
/* c8 ignore stop */
