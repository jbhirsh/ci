// The coverage comparison (ci#317, step 2): what an app offers against what its visual run shows.
// Pure: facts come in and findings go out. visual-coverage/cli.ts gathers and prints them.
//
// Known limits while it only reports: all facts come from the PR's run. A PR writing them by
// hand can look covered.
//
// A handwritten test's pictures are those written while it ran, possibly another worker's.
// Enforcement compares with main's crawl, taking pictures from their own tests.

import { keyOf } from './keys.ts';
import type { Open } from './keys.ts';
import { patternOf } from './patterns.ts';

/** Why a handwritten scenario can't be generated: the only reasons accepted. */
export const WHY = ['error', 'empty', 'loading', 'filled'] as const;
export type Why = (typeof WHY)[number];

/** One shot as the fixture records it. */
export interface Shot {
  /** the shot's file name, as visual review pairs it */
  name: string;
  /** the concrete path the shot was taken at, folded to a pattern by the crawl's */
  path: string;
  open: Open[];
  /** the picture's file, relative to the shots folder */
  png: string;
  /** a generated shot, or a handwritten scenario's (then `why` says why) */
  generated?: boolean;
  why?: string;
  /** a hash of the picture's bytes, for the redundancy check */
  hash?: string;
}

export interface Facts {
  /**
   * the keys the crawl found, with how each was reached. `on` lists the projects that found it, as
   * shot-name suffixes `-<project>-<platform>.png`. A generate.ts that wrote none leaves it out.
   */
  offered: { key: string; via: string; on?: string[] }[];
  /** the sidecar, as read from the artifact (untrusted) */
  sidecar: unknown;
  /** the picture files found on disk, relative to the shots folder */
  pngs: ReadonlySet<string>;
  /** the app's exceptions, read as data */
  exceptions: unknown;
  /** keys CI tried to shoot and could not, with the error */
  attempts: ReadonlyMap<string, string>;
}

/**
 * `unshot`: an offered key no shot shows, after a generated try (generate.ts). `stale-exception`:
 * exceptions are accepted only when CI's own shot failed, so nothing shootable hides.
 */
export type Kind =
  'unshot' | 'stale-exception' | 'no-reason' | 'bad-sidecar' | 'bad-exceptions' | 'missing-why' | 'redundant';

/**
 * `bad-sidecar`: a claimed picture is missing or the shape wrong. The PR's code writes the sidecar,
 * so it's never proof. `missing-why` and `redundant` concern handwritten scenarios.
 */
export interface Finding {
  kind: Kind;
  key: string;
  message: string;
}

export interface Report {
  findings: Finding[];
  /** keys shot that the crawl did not find: noted, never failed */
  extra: string[];
  /** exceptions in force, and handwritten scenarios, for the running count */
  exceptionCount: number;
  handwrittenCount: number;
}

/** The route part of a key. */
const routeOf = (key: string): string => key.split(' › ')[0];

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A sidecar's shots when it has the right shape; the problems when not. */
export function readSidecar(raw: unknown): { shots: Shot[]; problems: string[] } {
  const problems: string[] = [];
  const shots: Shot[] = [];
  if (!isObject(raw) || !Array.isArray(raw.shots)) return { shots, problems: ['the sidecar has no `shots` list'] };
  raw.shots.forEach((s: unknown, i) => {
    if (
      !isObject(s) ||
      typeof s.name !== 'string' ||
      typeof s.path !== 'string' ||
      typeof s.png !== 'string' ||
      !Array.isArray(s.open) ||
      !s.open.every((o: unknown) => isObject(o) && typeof o.role === 'string' && typeof o.name === 'string')
    ) {
      problems.push(`shot ${i} is not { name, path, open, png }`);
      return;
    }
    shots.push({
      name: s.name,
      path: s.path,
      open: s.open as Open[],
      png: s.png,
      generated: s.generated === true,
      why: typeof s.why === 'string' ? s.why : undefined,
      hash: typeof s.hash === 'string' ? s.hash : undefined,
    });
  });
  return { shots, problems };
}

/** The exceptions file's entries when it has the right shape (absent is none); the problems when not. */
export function readExceptions(raw: unknown): {
  entries: { key: string; reason: string }[];
  problems: string[];
} {
  if (raw === undefined) return { entries: [], problems: [] };
  if (!isObject(raw) || !isObject(raw.exceptions)) {
    return {
      entries: [],
      problems: ['visual-coverage.json must be { "exceptions": { "<key>": "<reason>" } }'],
    };
  }
  const entries = Object.entries(raw.exceptions).map(([key, reason]) => ({
    key,
    reason: typeof reason === 'string' ? reason.trim() : '',
  }));
  return { entries, problems: [] };
}

/**
 * Compares what the app offers with what the visual run shows.
 *
 * @param facts what the crawl, the sidecar, the disk and the app's settings say
 */
export function compare(facts: Facts): Report {
  const findings: Finding[] = [];
  const side = readSidecar(facts.sidecar);
  for (const p of side.problems) findings.push({ kind: 'bad-sidecar', key: '', message: p });
  const exc = readExceptions(facts.exceptions);
  for (const p of exc.problems) findings.push({ kind: 'bad-exceptions', key: '', message: p });

  // A shot counts only when its picture is there.
  const patterns = [...new Set(facts.offered.map((o) => routeOf(o.key)))];
  const keyOfShot = (s: Shot): string => keyOf(patternOf(s.path, patterns), s.open);
  const real: (Shot & { key: string })[] = [];
  for (const s of side.shots) {
    if (!facts.pngs.has(s.png)) {
      findings.push({
        kind: 'bad-sidecar',
        key: keyOfShot(s),
        message: `${s.name}: ${s.png} is not on disk`,
      });
    } else real.push({ ...s, key: keyOfShot(s) });
  }
  const shown = new Set(real.map((s) => s.key));
  // A shot is its project's by its file's suffix, the longest that fits, as one project's name can end another's.
  const projects = [...new Set(facts.offered.flatMap((o) => o.on ?? []))].sort((a, b) => b.length - a.length);
  const shownOn = new Set(real.map((s) => `${projects.find((p) => s.png.endsWith(p))} ${s.key}`));
  const excepted = new Map(exc.entries.map((e) => [e.key, e.reason]));

  for (const { key, via, on = [] } of facts.offered) {
    // Each project that found it shoots it: one project's shot can't stand in for another's that failed.
    const missing = on.filter((p) => !shownOn.has(`${p} ${key}`));
    if (shown.has(key) && missing.length === 0) {
      if (excepted.has(key)) {
        findings.push({
          kind: 'stale-exception',
          key,
          message: `${key} is listed as not shot, and is shot`,
        });
      }
      continue;
    }
    const reason = excepted.get(key);
    if (reason === undefined) {
      const where = missing.map((p) => ` in ${p.slice(1, -'.png'.length)}`).join(' and');
      findings.push({ kind: 'unshot', key, message: `${key} (reached by ${via}) has no shot${where}` });
    } else if (reason === '') {
      findings.push({
        kind: 'no-reason',
        key,
        message: `${key} is listed as not shot with no reason`,
      });
    } else if (!facts.attempts.has(key)) {
      findings.push({
        kind: 'stale-exception',
        key,
        message: `${key} is listed as not shot, but CI's own attempt to shoot it did not fail`,
      });
    }
  }

  const generated = new Map(real.filter((s) => s.generated && s.hash).map((s) => [s.key, s.hash]));
  for (const s of real) {
    if (s.generated) continue;
    if (!s.why || !(WHY as readonly string[]).includes(s.why)) {
      findings.push({
        kind: 'missing-why',
        key: s.key,
        message: `${s.name} is handwritten with ${s.why ? `why "${s.why}"` : 'no why'}: say ${WHY.join(', ')}`,
      });
    }
    if (s.hash && generated.get(s.key) === s.hash) {
      findings.push({
        kind: 'redundant',
        key: s.key,
        message: `${s.name} is identical to the generated shot of ${s.key}: delete it`,
      });
    }
  }

  const offeredKeys = new Set(facts.offered.map((o) => o.key));
  return {
    findings,
    extra: [...new Set(real.map((s) => s.key).filter((k) => !offeredKeys.has(k)))],
    exceptionCount: exc.entries.length,
    handwrittenCount: real.filter((s) => !s.generated).length,
  };
}
