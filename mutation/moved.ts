// Which of a PR's test files only hold tests moved from another, for scope.ts. A file split in two, or
// renamed, runs the same tests, so mutating what they test would find nothing.
//
// Each test is written out with its suites, what runs around it, and what declares each name it uses.
// A test moved when it reads the same on both sides. Where this can't tell, the file counts as
// changed, which only mutates more.

import { createHash } from 'node:crypto';
import path from 'node:path';
import type ts from 'typescript';
import { named } from './named.ts';
import { parse, printer, root } from './weakened.ts';
import type { Reads } from './weakened.ts';

/**
 * A statement as printed, with the names in it from outside and the files it loads. `made` is a
 * constant's, made by a call.
 */
type Piece = { text: string; uses: string[]; loads: string[]; made?: true };
/** An import: what of, from which file or package. */
type Import = { what: string; from: string };
/** What a suite, or a whole file, runs and names. A suite sees its parent's names too. */
type Scope = { head: string; runs: (Piece | Import)[]; names: Map<string, Piece | Import>; parent: Scope | null };
type Outline = { top: Scope; tests: (Piece & { scope: Scope })[] };

const TEST = /^[fx]?(it|test)$/;
const SUITE = /^([fx]?describe|suite)$/;

/** A test file's name, wherever a file says it. */
const TEST_NAME = /(?<![\w.-])[\w.-]+\.test\.[cm]?[jt]sx?\b/g;

/** Vitest's own word for the environment a file runs in: the one comment that matters. */
const ENVIRONMENT = /@(?:vitest|jest)-environment[^\n*]*/g;

/** What changes the tests around it, in a constant or in whatever makes it. */
const SETS_UP =
  /\b((before|after)(Each|All)|(vi|jest)\.(?!(fn|mocked|importActual)\b)|globalThis|process\.env|Object\.(assign|define))/;

/** Where the tests are that only Playwright runs. */
const END_TO_END = /(^|\/)e2e\//;

/** What takes a path to load, as its first argument. */
const LOADS = /^(import|require|(vi|jest)\.\w+)$/;

/** `text`'s tests, and what the file and each suite run and name. */
function outline(api: typeof ts, file: string, text: string, find: (to: string) => string): Outline {
  const source = parse(api, file, text);
  const print = printer(api, source);
  const top: Scope = { head: '', runs: [], names: new Map(), parent: null };
  const tests: Outline['tests'] = [];
  /** The file, from the repository's root, or the package that an import's path names. */
  const target = (to: string) => (to.startsWith('.') ? find(path.posix.join(path.posix.dirname(file), to)) : to);
  /** The path `node` is, where it is one that something loads or finds beside the file. */
  const loaded = (node: ts.Node) => {
    if (!api.isStringLiteralLike(node) || !node.text.startsWith('.')) return null;
    const by = node.parent;
    if (api.isLiteralTypeNode(by)) return api.isImportTypeNode(by.parent) ? node.text : null;
    if (api.isNewExpression(by)) return print(by).endsWith('import.meta.url)') ? node.text : null;
    if (api.isExportDeclaration(by)) return node.text;
    return api.isCallExpression(by) && LOADS.test(print(by.expression)) ? node.text : null;
  };
  const called = (node: ts.Node) => (api.isCallExpression(node) ? root(api, node) : '');
  const holdsTests = (node: ts.Node): boolean =>
    TEST.test(called(node)) || SUITE.test(called(node)) || Boolean(api.forEachChild(node, holdsTests));
  /** Whether a call runs as `node` does, rather than when something calls it. */
  const calls = (node: ts.Node): boolean =>
    api.isCallExpression(node) ||
    api.isNewExpression(node) ||
    (!api.isFunctionLike(node) && Boolean(api.forEachChild(node, calls)));
  /** The names a declaration makes. */
  const made = (node?: ts.Node): string[] => {
    if (!node) return [];
    if (api.isIdentifier(node)) return [node.text];
    if (api.isVariableStatement(node)) return made(node.declarationList);
    if (api.isVariableDeclarationList(node)) return node.declarations.flatMap(made);
    if (api.isObjectBindingPattern(node) || api.isArrayBindingPattern(node)) return [...node.elements].flatMap(made);
    return made((node as ts.Node & { name?: ts.Node }).name);
  };
  /** The names only the inside of `node` sees. */
  const local = (node: ts.Node) => {
    if (api.isBlock(node)) return node.statements.flatMap(made);
    if (api.isFunctionLike(node)) return node.parameters.flatMap(made);
    if (api.isForOfStatement(node) || api.isForInStatement(node) || api.isForStatement(node))
      return made(node.initializer);
    return made();
  };
  const piece = (node: ts.Node): Piece => {
    const uses = new Set<string>();
    const paths = new Map<string, string>();
    const walk = (at: ts.Node, hidden: Set<string>): void => {
      const to = loaded(at);
      if (to !== null) paths.set(to, target(to));
      if (api.isIdentifier(at)) return void (hidden.has(at.text) || uses.add(at.text));
      if (api.isQualifiedName(at)) return walk(at.left, hidden);
      const inside = new Set([...hidden, ...local(at)]);
      const { name, propertyName } = at as ts.Node & { name?: ts.Node; propertyName?: ts.Node };
      // a property's name is not one it uses, though `{ a }` uses `a`
      const key = api.isBindingElement(at) ? propertyName : !api.isShorthandPropertyAssignment(at) && name;
      api.forEachChild(at, (child) => {
        if (child !== key || !api.isIdentifier(child)) walk(child, inside);
      });
    };
    walk(node, new Set());
    // a move rewrites such a path, so it is written from the root
    let text = print(node).replace(/^export (?!\{|\*)/, '');
    for (const [to, from] of paths) for (const quote of `'"\``) text = text.replaceAll(quote + to + quote, `'${from}'`);
    return { text, uses: [...uses], loads: [...paths.values()] };
  };
  const bare = (what: string): Piece => ({ text: what, uses: [], loads: [] });
  for (const [environment] of text.matchAll(ENVIRONMENT)) top.runs.push(bare(environment));

  const readImport = (statement: ts.ImportDeclaration, scope: Scope) => {
    const from = target((statement.moduleSpecifier as ts.StringLiteral).text);
    const clause = statement.importClause;
    const bindings = clause?.namedBindings;
    scope.runs.push({ what: clause ? '' : 'only', from });
    if (clause?.name) scope.names.set(clause.name.text, { what: 'default', from });
    if (bindings && api.isNamespaceImport(bindings)) scope.names.set(bindings.name.text, { what: '*', from });
    if (bindings && api.isNamedImports(bindings))
      for (const { name, propertyName } of bindings.elements)
        scope.names.set(name.text, { what: (propertyName ?? name).text, from });
  };
  /** A suite's body read in a scope of its own; false when `statement` is no suite with one. */
  const readSuite = (statement: ts.Statement, scope: Scope): boolean => {
    const call = api.isExpressionStatement(statement) ? statement.expression : null;
    if (!call || !api.isCallExpression(call) || !SUITE.test(root(api, call))) return false;
    const body = call.arguments.find(
      (arg): arg is ts.ArrowFunction | ts.FunctionExpression =>
        api.isArrowFunction(arg) || api.isFunctionExpression(arg),
    );
    if (!body || !api.isBlock(body.body)) return false;
    // the head's own names are followed as something the suite runs
    const others = [call.expression, ...call.arguments.filter((arg) => arg !== body)].map(piece);
    const inner = { head: body.parameters.map(print).join(), runs: others, names: new Map(), parent: scope };
    body.body.statements.forEach((each) => read(each, inner));
    return true;
  };
  const read = (statement: ts.Statement, scope: Scope) => {
    if (api.isImportDeclaration(statement)) return readImport(statement, scope);
    if (readSuite(statement, scope)) return;
    const is = piece(statement);
    if (holdsTests(statement) && !api.isFunctionDeclaration(statement)) return void tests.push({ ...is, scope });
    if (api.isVariableStatement(statement)) {
      if (calls(statement)) scope.runs.push(Object.assign(is, { made: true }));
      for (const name of made(statement)) scope.names.set(name, is);
      return;
    }
    const { name } = statement as ts.Statement & { name?: ts.Node };
    if (name && api.isIdentifier(name)) scope.names.set(name.text, is);
    else scope.runs.push(is);
  };
  source.statements.forEach((statement) => read(statement, top));
  // a file whose tests can't be told apart is one test
  if (tests.length === 0) tests.push({ ...bare(''), scope: top });
  return { top, tests };
}

/**
 * Writes out one side's tests in full.
 *
 * @param api
 * @param of the side's files
 * @param mutated whether a file is one the PR's own changes are mutated in
 */
function writer(api: typeof ts, of: Reads['before'], mutated: (file: string) => boolean) {
  const find = (to: string) => named(to).find((file) => of(file) !== null) ?? to;
  const files = new Map<string, Outline | null>();
  /** A file the tests share, read; null for a package, a source, or a file with nothing to read. */
  const shared = (file: string) => {
    let found = files.get(file);
    if (found === undefined) {
      const text = mutated(file) ? null : of(file);
      found = text === null ? null : outline(api, file, text, find);
      files.set(file, found);
    }
    return found;
  };
  const write = ({ scope, ...test }: Outline['tests'][number]) => {
    const nothing = () => [new Set<Piece | Outline | string>(), [] as string[]] as const;
    let [seen, out] = nothing();
    const follow = (is: Piece, from: Scope) => {
      out.push(is.text);
      if (seen.has(is)) return;
      seen.add(is);
      is.loads.forEach(whole);
      for (const name of is.uses) {
        for (let at: Scope | null = from; at; at = at.parent) {
          const found = at.names.get(name);
          if (!found) continue;
          out.push(`${name}:`);
          if ('text' in found) follow(found, at);
          else load(found);
          break;
        }
      }
    };
    /** Whether making a constant sets something up. */
    const setsUp = (is: Piece, at: Scope) => {
      const kept = [seen, out] as const;
      [seen, out] = nothing();
      follow(is, at);
      const found = out.some((line) => SETS_UP.test(line));
      [seen, out] = kept;
      return found;
    };
    const run = (at: Scope) => {
      for (const is of at.runs) {
        if ('text' in is && is.made && !setsUp(is, at)) continue;
        if ('text' in is) follow(is, at);
        else {
          const file = shared(is.from);
          if (is.what && !file) out.push(`import ${is.from}`);
          if (!file || seen.has(file)) continue;
          seen.add(file);
          run(file.top);
        }
      }
    };
    /** Reads a shared file whole, and those it takes from, where what is used of it isn't clear. */
    const whole = (from: string) => {
      const file = shared(from);
      if (!file || seen.has(from)) return;
      seen.add(from);
      out.push(of(from) as string);
      for (const is of file.top.runs)
        if ('from' in is) whole(is.from);
        else is.loads.forEach(whole);
    };
    const load = ({ what, from }: Import) => {
      const file = shared(from);
      const found = file?.top.names.get(what);
      if (file && found && 'text' in found) return follow(found, file.top);
      out.push(`${what} of ${from}`);
      whole(from);
    };
    const around = (at: Scope) => {
      if (at.parent) around(at.parent);
      out.push(`{ (${at.head})`);
      run(at);
    };
    around(scope);
    follow(test, scope);
    return out.join('\n');
  };
  return (file: string, text: string) => {
    const runner = END_TO_END.test(file) ? 'end to end\n' : '';
    // Only a digest is kept. A test's text holds every file it shares, so a large PR's took over 4 GB.
    return outline(api, file, text, find).tests.map((test) => ({
      file,
      test: createHash('sha256')
        .update(runner + write(test))
        .digest('hex'),
    }));
  };
}

/**
 * Those of `files`, the changed and deleted test files, whose tests all moved unchanged.
 *
 * @param files
 * @param reads
 * @param mutated whether Stryker mutates a file: a change to one is mutated anyway
 */
export function moved(files: string[], reads: Reads, mutated: (file: string) => boolean): Set<string> {
  const { api, before, now } = reads;
  if (api === null) return new Set();
  // A test that names one beside it, to read it, has to say the new name.
  const renamed = (file: string, text: string) =>
    text.replace(TEST_NAME, (name) => {
      const beside = path.posix.join(path.posix.dirname(file), name);
      return (before(beside) === null) === (now(beside) === null) ? name : 'a moved test';
    });
  const read = (of: Reads['before']) => {
    const texts = new Map<string, string | null>();
    const once = (file: string) => {
      if (!texts.has(file)) texts.set(file, of(file));
      return texts.get(file) as string | null;
    };
    const write = writer(api, once, mutated);
    return files
      .filter((file) => once(file) !== null)
      .flatMap((file) => write(file, renamed(file, once(file) as string)));
  };
  const [old, next] = [read(before), read(now)];
  const times = (side: typeof old) => {
    const counts = new Map<string, number>();
    for (const { test } of side) counts.set(test, (counts.get(test) ?? 0) + 1);
    return counts;
  };
  const [was, is] = [times(old), times(next)];
  const changed = new Set(
    [...old, ...next].filter(({ test }) => was.get(test) !== is.get(test)).map(({ file }) => file),
  );
  return new Set(files.filter((file) => !changed.has(file)));
}
