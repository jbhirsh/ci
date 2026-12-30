// Which of main's tests a PR may have weakened, for scope.ts to re-check what they caught.
//
// A test whose own text changed, or is gone, is one. So is every test of a file whose shared parts
// changed. That is anything outside the tests, or a helper, mock or fixture it loads. Comments,
// layout and a new import are no change. Nor is a plain suite only one copy has. Without
// TypeScript (before the install) a changed file counts whole.

import path from 'node:path';
import type ts from 'typescript';
import { relativeName } from './report.ts';
import type { Report } from './report.ts';
import { must } from '../lib/must.ts';

/** A test call and its lines. */
type Test = { text: string; first: number; last: number };
/** A test file's parts, each printed without comments or layout. What a suite holds starts with its head. */
export type Parts = { tests: Test[]; suites: string[]; shared: string[]; imports: string[] };

/** What a PR's copy of a file can be read with. */
export type Reads = {
  /** the file's text at the merge base */
  before: (file: string) => string | null;
  /** the PR's text, or null when it has no such file */
  now: (file: string) => string | null;
  api: typeof ts | null;
};

export function parse(api: typeof ts, file: string, text: string) {
  const kind = /x$/.test(file) ? api.ScriptKind.TSX : api.ScriptKind.TS;
  return api.createSourceFile(file, text, api.ScriptTarget.Latest, true, kind);
}

export function printer(api: typeof ts, source: ts.SourceFile) {
  const print = api.createPrinter({ removeComments: true });
  return (node: ts.Node) => print.printNode(api.EmitHint.Unspecified, node, source);
}

/** The name a call starts with: `it` for `it.each(rows)('…', fn)`. */
export function root(api: typeof ts, node: ts.Expression): string {
  if (api.isIdentifier(node)) return node.text;
  if (api.isCallExpression(node) || api.isPropertyAccessExpression(node)) return root(api, node.expression);
  if (api.isTaggedTemplateExpression(node)) return root(api, node.tag);
  return '';
}

/** What reaches a whole file from inside a test: the runner moves it to the top. */
const HOISTED = /\b(vi|jest)\.(mock|unmock|hoisted)\(/;
/** What reaches a whole file when a suite's own body runs it. */
const SETS_UP = /\b((vi|jest)\.(?!(fn|mocked|importActual)\b)|globalThis|process\.env|Object\.(assign|define))/;
const HOOK = /^(before|after)(Each|All)\(/;

/** `text`'s tests, its imports, and the rest: each suite's head and every other statement. */
export function parts(api: typeof ts, file: string, text: string): Parts {
  const source = parse(api, file, text);
  const print = printer(api, source);
  const line = (at: number) => source.getLineAndCharacterOfPosition(at).line + 1;
  const found: Parts = { tests: [], suites: [], shared: [], imports: [] };
  const everywhere = (what: string) => void found.shared.push(`file: ${what}`);
  const readTest = (statement: ts.Statement, suite: string, written: string) => {
    const [first, last] = [line(statement.getStart()), line(statement.getEnd())];
    if (HOISTED.test(written)) everywhere(written);
    found.tests.push({ text: `${suite}${written}`, first, last });
  };
  /** A suite's head and body; false when it has no body to read. */
  const readSuite = (call: ts.CallExpression, suite: string): boolean => {
    const { expression, arguments: args } = call;
    const body = args.find(
      (arg): arg is ts.ArrowFunction | ts.FunctionExpression =>
        api.isArrowFunction(arg) || api.isFunctionExpression(arg),
    );
    if (!body || !api.isBlock(body.body)) return false;
    const head = `${suite}${print(expression)}(${args
      .filter((arg) => arg !== body)
      .map(print)
      .join(', ')}) `;
    found.suites.push(head);
    found.shared.push(head);
    body.body.statements.forEach((inner) => read(inner, head));
    return true;
  };
  const read = (statement: ts.Statement, suite: string) => {
    if (api.isImportDeclaration(statement)) return void found.imports.push(print(statement));
    const call = api.isExpressionStatement(statement) ? statement.expression : null;
    const name = call && api.isCallExpression(call) ? root(api, call) : '';
    const written = print(statement);
    // One focused test or suite stops every other in the file.
    if (/^[fx]?(it|test|describe)$/.test(name) && /^f|^[\w.]+\.only\b/.test(written)) everywhere(written);
    if (/^[fx]?(it|test)$/.test(name)) return readTest(statement, suite, written);
    if (/^[fx]?describe$/.test(name) && readSuite(call as ts.CallExpression, suite)) return;
    // A suite's own statement stays in it only as a hook or a declaration. A loop may make tests of its own.
    const declares = api.isVariableStatement(statement) || api.isDeclarationStatement(statement);
    const stays = !HOISTED.test(written) && (HOOK.test(written) || (declares && !SETS_UP.test(written)));
    if (suite && !stays) everywhere(`${suite}${written}`);
    found.shared.push(`${suite}${written}`);
  };
  source.statements.forEach((statement) => read(statement, ''));
  return found;
}

/** Whether `now` holds every one of `before`, as often. */
function holds(now: string[], before: string[]) {
  const left = [...now];
  return before.every((text) => {
    const at = left.indexOf(text);
    return at >= 0 && left.splice(at, 1).length > 0;
  });
}

/**
 * Whether what `old`'s tests share reads the same in `next`. A suite only one of them has says nothing of
 * the others' tests, nor does a new import.
 */
function sharesSame(old: Parts, next: Parts) {
  const kept = (of: Parts, other: Parts) => {
    const alone = of.suites.filter((head) => !other.suites.includes(head));
    return of.shared.filter((text) => !alone.some((head) => text.startsWith(head))).join('\n');
  };
  return kept(old, next) === kept(next, old) && holds(next.imports, old.imports);
}

/** The ids of `file`'s tests that changed, or null when all of them may have. */
export function changedIn(
  file: string,
  before: string,
  now: string,
  tests: { id: string; location?: { start?: { line?: number } } }[],
  api: typeof ts,
): string[] | null {
  const old = parts(api, file, before);
  const next = parts(api, file, now);
  if (!sharesSame(old, next)) return null;
  const kept = next.tests.map((test) => test.text);
  const gone = old.tests.filter((test) => !holds(kept, [test.text]));
  return tests
    .filter(({ location }) => {
      const at = location?.start?.line;
      return at === undefined || gone.some((test) => at >= test.first && at <= test.last);
    })
    .map((test) => test.id);
}

/**
 * Whether main's results hold every test the PR changes or removes in `file`, so what they caught is
 * known. Not so for one main changed since that run. Null when it only adds tests, which caught nothing.
 */
export function recorded(baseline: Report, file: string, cwd: string, { before, now, api }: Reads) {
  const result = Object.entries(baseline.testFiles ?? {}).find(([name]) => relativeName(name, cwd) === file)?.[1];
  const [ran, was] = [result?.source, before(file)];
  if (was === null) return null;
  if (typeof ran !== 'string' || api === null) return false;
  const read = (text: string) => parts(api, file, text);
  const [old, mid, next] = [read(ran), read(was), read(now(file) ?? '')] as const;
  const texts = (of: Parts) => of.tests.map((test) => test.text);
  const same = sharesSame(must(mid), next);
  const touched = same ? texts(must(mid)).filter((text) => !holds(texts(must(next)), [text])) : texts(must(mid));
  if (same && touched.length === 0) return null;
  return sharesSame(must(old), mid) && holds(texts(must(old)), touched);
}

// Where the apps keep what tests share.
export const SUPPORT = /(^|\/)(__tests__|__mocks__|test|tests|fixtures|test-fixtures)\//;

/**
 * Whether a changed support file may change what a test that loads it asserts. Only new
 * declarations and imports can't.
 */
export function rewritten(file: string, { before, now, api }: Reads) {
  const old = before(file);
  if (old === null) return false;
  const next = now(file);
  if (next === null || api === null || !/\.[cm]?[jt]sx?$/.test(file)) return next !== old;
  const print = (text: string) => {
    const source = parse(api, file, text);
    const each = printer(api, source);
    return source.statements.map((statement) => ({ statement, text: each(statement) }));
  };
  const was = print(old).map((s) => s.text);
  const is = print(next);
  const added = is.filter((s) => !was.includes(s.text));
  return (
    !holds(
      is.map((s) => s.text),
      was,
    ) ||
    added.some(
      ({ statement: s }) =>
        api.isExpressionStatement(s) || api.isIfStatement(s) || api.isForStatement(s) || api.isForOfStatement(s),
    )
  );
}

/**
 * The ids of main's tests the PR may have weakened, with the files they are in. `changed` holds the
 * changed and deleted files, and `loads` gives the files a file imports.
 */
export function weakened(
  baseline: Report,
  changed: string[],
  cwd: string,
  reads: Reads,
  loads: (file: string) => string[],
) {
  const support = changed.filter((file) => SUPPORT.test(file) && !/\.test\./.test(file));
  const shared = new Set(support.filter((file) => rewritten(file, reads)));
  // Jest loads a `__mocks__` file without any import of it.
  const everywhere = [...shared].some((file) => /(^|\/)__mocks__\//.test(file));
  const reaches = (file: string) => {
    const seen = new Set([file]);
    for (const next of seen) for (const loaded of loads(next)) seen.add(loaded);
    return [...seen].some((loaded) => shared.has(loaded));
  };
  const ids = new Set<string>();
  const files: string[] = [];
  for (const [name, result] of Object.entries(baseline.testFiles ?? {})) {
    const file = relativeName(name, cwd);
    const tests = result.tests ?? [];
    let hit: string[] | null = [];
    if (everywhere || (shared.size > 0 && reaches(file))) hit = null;
    else if (changed.includes(file)) {
      const now = reads.now(file);
      // The ids' lines are in the text main ran, which the merge base may have moved from.
      const before = (result as { source?: string }).source ?? reads.before(file);
      hit =
        now === null || before === null || reads.api === null ? null : changedIn(file, before, now, tests, reads.api);
    }
    const found = hit ?? tests.map((test) => test.id);
    if (found.length === 0) continue;
    for (const id of found) ids.add(id);
    files.push(path.posix.normalize(file));
  }
  return { ids, files };
}
