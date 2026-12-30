/**
 * Reads an app's shown words with its own TypeScript: JSX text, readable attributes, sentence-like
 * strings. Rulebook quotes, class names, queries, icon paths and lint reasons are left out. A value
 * counts as one word.
 */
import type ts from 'typescript';
import { must } from '../lib/must.ts';

export interface AppText {
  text: string;
  line: number;
}

type TS = typeof ts;

/** Attributes a person reads or hears. */
const READ = new Set(
  'aria-label label title placeholder alt accessibilityLabel accessibilityHint hint message text'.split(' '),
);
const SKIPPED = new Set('quote quotes className class query d path style'.split(' '));
const skipped = (name: string) => SKIPPED.has(name) || name.startsWith('data-');
/** Tags that sit inside a sentence; any other ends the one around it. */
const INLINE = new Set('a b i em strong code span Text Link'.split(' '));
const VALUE = 'X';
const BREAK = '\n';

/** Whether a string reads as a sentence: a capital, then words, not class names or path data. */
export function readsAsSentence(text: string): boolean {
  const t = text.trim();
  if (!/^[\p{Lu}\p{N}“"]/u.test(t) || !/\p{Ll}{2}[,;:]? \p{Ll}{2}/u.test(t) || /[{}<>=]/.test(t)) return false;
  const tokens = t.split(' ');
  const classes = tokens.filter((w) => /^[a-z][a-z0-9-]*[-:][\w[(/-]|\[/.test(w)).length;
  return tokens.length > 3 && classes * 3 < tokens.length;
}

/** The app's texts in one source file. */
export function textsOf(api: TS, name: string, source: string): AppText[] {
  const file = api.createSourceFile(
    name,
    source,
    api.ScriptTarget.Latest,
    undefined,
    name.endsWith('x') ? api.ScriptKind.TSX : api.ScriptKind.TS,
  );
  const out: AppText[] = [];
  /** what has been asked for its text already, so that no part of a longer one is read again */
  const taken = new Set<ts.Node>();
  const add = (text: string, node: ts.Node) => {
    const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
    for (const part of text.split(BREAK)) {
      const flat = part.replace(/\s+/g, ' ').trim();
      if (flat !== '') out.push({ text: flat, line });
    }
  };
  /** A string's text, whole when it is joined from several with `+`. Null for anything else. */
  const stringOf = (node: ts.Node): string | null => {
    let text: string | null = null;
    if (api.isStringLiteralLike(node)) text = node.text;
    else if (api.isTemplateExpression(node)) {
      text = node.head.text + node.templateSpans.map((s) => VALUE + s.literal.text).join('');
    } else if (api.isParenthesizedExpression(node)) text = stringOf(node.expression);
    else if (api.isBinaryExpression(node) && node.operatorToken.kind === api.SyntaxKind.PlusToken) {
      const [left, right] = [stringOf(node.left), stringOf(node.right)];
      if (left !== null || right !== null) text = (left ?? VALUE) + (right ?? VALUE);
    }
    taken.add(node);
    return text;
  };
  const tagOf = (node: ts.JsxElement) => node.openingElement.tagName.getText(file);
  const inline = (node: ts.Node) => api.isJsxElement(node) && INLINE.has(tagOf(node));
  const flat = (node: ts.Node): string => {
    // JSX drops a line break, and the indent after it, between words.
    if (api.isJsxText(node)) return node.text.replace(/\s/g, ' ');
    if (api.isJsxExpression(node)) {
      if (node.expression === undefined) return '';
      return stringOf(node.expression) ?? VALUE;
    }
    return inline(node) ? inside(node as ts.JsxElement) : BREAK;
  };
  /** What a tag holds. Two inline tags with nothing the page shows between them are two texts. */
  const inside = (node: ts.JsxElement | ts.JsxFragment): string => {
    const shown = node.children.filter((c) => !(api.isJsxText(c) && c.containsOnlyTriviaWhiteSpaces));
    return shown.map((c, i) => (i > 0 && inline(c) && inline(must(shown[i - 1])) ? BREAK : '') + flat(c)).join('');
  };
  /** What the reader never sees: imports, exports, skipped keys and class strings. */
  const unread = (node: ts.Node) =>
    api.isImportDeclaration(node) ||
    api.isExportDeclaration(node) ||
    (api.isPropertyAssignment(node) && skipped(node.name.getText(file).replace(/['"]/g, ''))) ||
    (api.isVariableDeclaration(node) && node.name.getText(file).toLowerCase().endsWith('class'));
  /** Reads an attribute's own text; true when nothing inside it is left to read. */
  const takenWhole = (node: ts.JsxAttribute): boolean => {
    const attribute = node.name.getText(file);
    if (skipped(attribute)) return true;
    if (!READ.has(attribute) || !node.initializer || !api.isStringLiteral(node.initializer)) return false;
    add(node.initializer.text, node);
    return true;
  };
  const visit = (node: ts.Node, inSentence?: boolean) => {
    if (unread(node)) return;
    if (api.isJsxAttribute(node) && takenWhole(node)) return;
    let inner = false;
    if (api.isJsxElement(node) || api.isJsxFragment(node)) {
      if (!(inSentence && inline(node))) add(inside(node), node);
      inner = true;
    }
    const text = taken.has(node) ? null : stringOf(node);
    if (text !== null && readsAsSentence(text)) add(text, node);
    api.forEachChild(node, (child) => visit(child, inner));
  };
  visit(file);
  return out;
}
