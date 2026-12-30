// Which of an app's scripts/ files a screenshot can depend on. They are those that files that build
// or shoot a screen import or run, and what those import in turn. ui-scope counts none.

import path from 'node:path';
import { must } from '../lib/must.ts';

/** A path as an import names it: with no code extension. */
function bare(file: string): string {
  return file.replace(/\.[cm]?[jt]sx?$/, '');
}

/**
 * The text to look for paths in. Of package.json, that is the npm scripts that
 * build, serve or install the app: the rest are run by hand.
 */
function source(file: string, text: string): string {
  if (file !== 'package.json') return text;
  const { scripts = {} } = JSON.parse(text) as { scripts?: Record<string, string> };
  return Object.keys(scripts)
    .filter((name) => /^(?:pre|post)?(?:build|dev|install|prepare|preview|start)/.test(name))
    .map((name) => must(scripts[name]))
    .join('\n');
}

/** Each path a file names: quoted, relative or from the root into scripts/, or after `node`. */
function named(file: string, text: string): string[] {
  const quoted = [...text.matchAll(/(['"`])((?:\.{1,2}\/|scripts\/)[^'"`\n]+)\1/g)].map(([, , found]) =>
    must(found).startsWith('.') ? path.posix.join(path.posix.dirname(file), must(found)) : must(found),
  );
  const run = [...text.matchAll(/\bnode [^\n]*?\b(scripts\/[^\s'"`]+)/g)].map(([, found]) => must(found));
  return [...quoted, ...run];
}

/**
 * The scripts that `from` reach.
 *
 * @param files the app's files
 * @param from those to start at
 * @param read a file's text
 */
export function scriptsUsed(files: string[], from: string[], read: (file: string) => string): Set<string> {
  const scripts = files.filter((file) => file.startsWith('scripts/'));
  const used = new Set<string>();
  const visit = (file: string) => {
    if (bare(file) === file && file !== 'package.json' && !/\.ya?ml$/.test(file)) return;
    for (const target of named(file, source(file, read(file)))) {
      const wanted = [bare(target), `${target}/index`];
      for (const script of scripts) {
        if (used.has(script) || !wanted.includes(bare(script))) continue;
        used.add(script);
        visit(script);
      }
    }
  };
  for (const file of from) visit(file);
  return used;
}
