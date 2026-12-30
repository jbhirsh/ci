// Narrows a restored Stryker incremental file to what a PR run mutates,
// rewriting it in place.
//
// In incremental mode, Stryker scores every old result, in scope or not. Main's baseline would
// dilute a small PR with the whole project. A PR's own old results could fail it on unchanged
// files. So unscoped files and lines are dropped (report.ts). Test files stay: Stryker reads them.
//
// Usage: node narrow.ts <incremental file> <comma-separated scope> [comma-separated changed tests]

import { existsSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { appRoot } from '../lib/app.ts';
import { killedByAny, testIds } from './caught.ts';
import { inRanges, parseReport, parseScope, readText, relativeName } from './report.ts';
import { readSettings, readStrykerConfig } from './settings.ts';
import type { Mutant, Report } from './report.ts';
import { isMain } from '../lib/entry.ts';

/**
 * End lines (1-based) Stryker's diff leaves in place. Both copies match up to them, ignoring line
 * endings. The new file mustn't repeat that start later.
 */
export function staysPut(before: string, now: string): (end: number) => boolean {
  const old = before.split(/\r?\n/);
  const text = now.replace(/\r\n/g, '\n');
  const current = text.split('\n');
  // Old results are placed by Stryker diffing the report's `source` with now. If a start repeats later,
  // the diff can slide an insertion above it. Matching lines alone isn't enough either.
  let unchanged = 0;
  // A line past the end of `current` reads as undefined, never equal to one of `old`.
  while (unchanged < old.length && old[unchanged] === current[unchanged]) unchanged++;
  return (end) => end >= 1 && end <= unchanged && text.indexOf(old.slice(0, end).join('\n'), 1) === -1;
}

/**
 * The report cut to `scope`'s files and lines. Ranges keep mutants unmoved between report source
 * and `read` (null: unreadable).
 *
 * @param report
 * @param scope
 * @param cwd
 * @param options
 * @param options.read a file's text now
 * @param options.ignoresStatic if static mutants are ignored
 */
export function narrow(
  report: Report,
  scope: string[],
  cwd: string,
  {
    read = (file) => readText(path.resolve(cwd, file)),
    ignoresStatic = false,
    retest = new Set(),
  }: { read?: (file: string) => string | null; ignoresStatic?: boolean; retest?: ReadonlySet<string> } = {},
): Report {
  // A verdict a changed test gave is run again. Stryker sees a test's own body change, not a shared
  // fixture above it.
  const distrusted = testIds(report, retest, cwd);
  const wanted = parseScope(scope, cwd);
  const files: NonNullable<Report['files']> = {};
  // With static mutants ignored, a static one stays only if covered and caught. A sweep testing
  // them leaves uncovered results that would count here. A survivor covered only by a test's
  // fresh import stays covered after that stops.
  const kept = (m: Mutant) =>
    !killedByAny(m, distrusted) &&
    (!ignoresStatic || m.static !== true || (Boolean(m.coveredBy?.length) && m.status !== 'Survived'));
  for (const [name, original] of Object.entries(report.files ?? {})) {
    const key = relativeName(name, cwd);
    if (!wanted.has(key)) continue;
    const file =
      ignoresStatic || distrusted.size > 0 ? { ...original, mutants: original.mutants?.filter(kept) ?? [] } : original;
    const ranges = wanted.get(key);
    if (!ranges) {
      files[name] = file;
      continue;
    }
    // Inserted code can repeat lines, and moved code would keep its result (BoardGames#343).
    // Dropped in-range mutants are re-tested: slower, never wrong. Whole files keep all.
    const before = typeof file.source === 'string' ? file.source : null;
    const now = before === null ? null : read(key);
    if (before === null || now === null) {
      files[name] = { ...file, mutants: [] };
      continue;
    }
    const stays = staysPut(before, now);
    files[name] = {
      ...file,
      mutants:
        file.mutants?.filter((m) => {
          const end = Number(m.location?.end?.line);
          return inRanges(m, ranges) && stays(end);
        }) ?? [],
    };
  }
  return { ...report, files };
}

/**
 * Narrows in place. A missing file stays missing, so Stryker runs every mutant. An unparsable one
 * is deleted, as Stryker would stop.
 */
export function narrowFile(
  file: string,
  scope: string[],
  cwd: string,
  {
    log = console.log,
    ignoresStatic = false,
    retest = new Set(),
  }: { log?: (line: string) => void; ignoresStatic?: boolean; retest?: ReadonlySet<string> } = {},
) {
  if (!existsSync(file)) {
    log(`No incremental file at ${file}: every mutant in scope will run.`);
    return;
  }
  const report = parseReport(readText(file));
  if (report === null) {
    rmSync(file);
    log(`Unreadable incremental file at ${file}, removed: every mutant in scope will run.`);
    return;
  }
  const narrowed = narrow(report, scope, cwd, { ignoresStatic, retest });
  writeFileSync(file, JSON.stringify(narrowed));
  const kept = Object.keys(narrowed.files ?? {}).length;
  const total = Object.keys(report.files ?? {}).length;
  log(`Kept ${kept} of ${total} file(s) from the incremental file for this run's scope.`);
}

/**
 * The command line: `<file> <scope>`. Returns the exit code.
 */
export function main(args: string[], cwd: string = appRoot()) {
  const [file, scope, retest = ''] = args;
  if (!file || scope === undefined) {
    console.error('Usage: narrow.ts <incremental file> <comma-separated files or file:lines> [changed tests]');
    return 2;
  }
  const config = readStrykerConfig(readSettings(cwd), cwd);
  narrowFile(file, scope.split(','), cwd, {
    log: console.log,
    ignoresStatic: config.raw.ignoreStatic === true,
    retest: new Set(retest.split(',').filter(Boolean)),
  });
  return 0;
}

if (isMain(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
