// Restores base Claude instructions pre-review, so PRs can't rewrite them. Every CLAUDE.md,
// CLAUDE.local.md, `.claude/` matches base; additions are removed. The diff still shows the
// changes.
//
// CLI: `node restore.ts`, run from the app's checkout, with BASE_REF.

import { execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { appRoot } from '../lib/app.ts';
import { isMain } from '../lib/entry.ts';
import { must } from '../lib/must.ts';

/**
 * Whether a repo path is Claude's: instructions or settings, or a `.claude`
 * itself (a symlink git lists as one path).
 */
export function isClaudeFile(file: string): boolean {
  const parts = file.split('/');
  const name = parts[parts.length - 1];
  return name === 'CLAUDE.md' || name === 'CLAUDE.local.md' || parts.includes('.claude');
}

function git(root: string, args: string[]): string {
  return execFileSync('git', ['-C', root, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
  });
}

/**
 * Whether something other than a real folder (a symlink, not followed, or a
 * file) stands at a path.
 */
function inTheWay(p: string): boolean {
  try {
    return !lstatSync(p).isDirectory();
  } catch {
    return false;
  }
}

/**
 * A repo path's real folder, via real folders only (replacing symlinks or files).
 *
 * @returns the file's absolute path
 */
function realPathFor(root: string, file: string): string {
  // A PR symlink could redirect base-copy writes, say onto these scripts. So write only through
  // real folders, replacing files. Only `@` imports naming instruction files are restored.
  const parts = file.split('/');
  let dir = root;
  for (const part of parts.slice(0, -1)) {
    dir = path.join(dir, part);
    if (inTheWay(dir)) rmSync(dir);
    mkdirSync(dir, { recursive: true });
  }
  return path.join(dir, must(parts[parts.length - 1]));
}

/**
 * Makes the checkout's Claude files the base's. Returns what it changed.
 */
export function restoreFromBase({ root, base }: { root: string; base: string }): {
  restored: string[];
  removed: string[];
} {
  const ref = `origin/${base}`;
  const list = (args: string[]) => git(root, args).split('\0').filter(isClaudeFile);
  const inBase = new Set(list(['ls-tree', '-r', '-z', '--name-only', ref]));
  const inHead = list(['ls-files', '-z']);
  const restored = [];
  const removed = [];
  // PR additions go first, so a file made a folder (or the reverse)
  // isn't in the way of its copy.
  for (const file of inHead) {
    if (inBase.has(file)) continue;
    rmSync(realPathFor(root, file), { force: true, recursive: true });
    removed.push(file);
  }
  for (const file of inBase) {
    const target = realPathFor(root, file);
    rmSync(target, { force: true, recursive: true });
    writeFileSync(target, execFileSync('git', ['-C', root, 'show', `${ref}:${file}`]));
    restored.push(file);
  }
  return { restored, removed };
}

if (isMain(import.meta.url)) {
  const { restored, removed } = restoreFromBase({
    root: appRoot(),
    base: process.env.BASE_REF || 'main',
  });
  console.log(`Claude's files from the base: ${restored.length} restored, ${removed.length} the PR added removed.`);
}
