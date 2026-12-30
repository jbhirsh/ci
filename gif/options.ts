// The web recorder's command line (cli.ts), read without side effects. The
// setup module adds options (scenario.ts).
//
//     <scenario>          the scenario module, from the app's root
//     --dir <folder>      publish GIFs to the pictures branch under <folder>/
//     --no-push           with --dir: commit only
//     --base <ref>        what "before" builds from (origin/main), fetched if remote
//     --after-only        only "after", for new UI
//     --before-may-fail   keep "after" if "before" fails (automatic runs, pr-gif.yml)
//     --side-by-side      one labelled GIF
//     --width <px>        each GIF's width
//     --fps <n>           most frames a second (gif.fps)
//     --scale <n>         device pixels per CSS pixel (gif.scale)
//     --mode <mode>       Vite build mode (gif.build.mode)
//     --branch <name>     pictures branch (gif.branch)
//     --repo <owner/name> for links (from origin)
//     --keep              keep the work directory

import { parseArgs } from 'node:util';
import type { GifSettings } from './settings.ts';
import { must } from '../lib/must.ts';

export type OptionSpecs = Record<string, { type: 'boolean' | 'string'; default?: boolean | string }>;

/** What cli.ts was asked to do. */
export type Options = {
  scenario: string;
  dir: string | undefined;
  push: boolean;
  base: string;
  afterOnly: boolean;
  beforeMayFail: boolean;
  sideBySide: boolean;
  width: number | undefined;
  fps: number;
  scale: number;
  mode: string | undefined;
  branch: string;
  repo: string | undefined;
  keep: boolean;
  /** the setup module's own options */
  app: Record<string, string | boolean | undefined>;
};

export const USAGE =
  'usage: gif <scenario> [--dir <PR>] [--no-push] [--base origin/main] [--after-only | --side-by-side | --before-may-fail] ' +
  '[--width <px>] [--fps <n>] [--scale <n>] [--mode <mode>] [--branch <name>] ' +
  '[--repo owner/name] [--keep]';

const OWN: OptionSpecs = {
  dir: { type: 'string' },
  'no-push': { type: 'boolean' },
  base: { type: 'string' },
  'after-only': { type: 'boolean' },
  'before-may-fail': { type: 'boolean' },
  'side-by-side': { type: 'boolean' },
  width: { type: 'string' },
  fps: { type: 'string' },
  scale: { type: 'string' },
  mode: { type: 'string' },
  branch: { type: 'string' },
  repo: { type: 'string' },
  keep: { type: 'boolean' },
};

function positive(flag: string, value: unknown, fallback: number | undefined) {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!(n > 0)) throw new Error(`${flag} takes a number above 0\n${USAGE}`);
  return n;
}

/** Where to publish, if given: a folder name and a repository. */
function checkWhere(dir: string | undefined, repo: string | undefined) {
  if (dir !== undefined && (!/^[\w.-]+$/.test(dir) || /^\.+$/.test(dir))) {
    throw new Error(`--dir is one folder name (letters, digits, . _ -), not ${dir}`);
  }
  if (repo !== undefined && !/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('--repo must be owner/name');
}

/** Which sides to record, refusing flags that need both with only one. */
function sides(values: Record<string, unknown>) {
  const afterOnly = values['after-only'] === true;
  const sideBySide = values['side-by-side'] === true;
  if (afterOnly && sideBySide) throw new Error('--side-by-side needs a before: drop --after-only');
  const beforeMayFail = values['before-may-fail'] === true;
  if (beforeMayFail && (afterOnly || sideBySide)) {
    throw new Error('--before-may-fail is for a separate before and after: drop the other');
  }
  return { afterOnly, sideBySide, beforeMayFail };
}

/**
 * Reads the command line (after node and the script). Throws, with the
 * usage, on anything it can't use. `appOptions` are the setup module's; one
 * named like the recorder's own is refused, as it would shadow it.
 */
export function parseOptions(
  argv: readonly string[],
  { settings, appOptions = {} }: { settings: GifSettings; appOptions?: OptionSpecs },
): Options {
  const clash = Object.keys(appOptions).filter((name) => name in OWN);
  if (clash.length > 0) throw new Error(`the setup module's --${clash[0]} clashes with the recorder's own`);
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: [...argv],
      allowPositionals: true,
      options: { ...OWN, ...appOptions },
    });
  } catch (error) {
    throw new Error(`${error instanceof Error ? error.message : String(error)}\n${USAGE}`, {
      cause: error,
    });
  }
  const { values, positionals } = parsed;
  const str = (name: string) => {
    const v = values[name];
    return typeof v === 'string' ? v : undefined;
  };
  if (positionals.length !== 1) throw new Error(`one scenario, please\n${USAGE}`);
  const dir = str('dir');
  const repo = str('repo');
  checkWhere(dir, repo);
  const { afterOnly, sideBySide, beforeMayFail } = sides(values);
  if (values['no-push'] === true && dir === undefined) {
    throw new Error('--no-push is for publishing: give --dir too');
  }
  const app: Record<string, string | boolean | undefined> = {};
  for (const [name, spec] of Object.entries(appOptions)) {
    const v = values[name];
    app[name] = Array.isArray(v) ? v[0] : (v ?? spec.default);
  }
  return {
    scenario: must(positionals[0]),
    dir,
    push: values['no-push'] !== true,
    base: str('base') ?? 'origin/main',
    afterOnly,
    beforeMayFail,
    sideBySide,
    width: positive('--width', values.width, undefined),
    fps: positive('--fps', values.fps, settings.fps) as number,
    scale: positive('--scale', values.scale, settings.scale) as number,
    mode: str('mode') ?? settings.build.mode,
    branch: str('branch') ?? settings.branch,
    repo,
    keep: values.keep === true,
    app,
  };
}

/** Default GIF width: the window's, up to 700; side by side, two (each up to 496) plus 8px. */
export function defaultWidth(viewportWidth: number, sideBySide: boolean) {
  if (!sideBySide) return Math.min(700, viewportWidth);
  // ffmpeg.ts's sideBySideFilter splits its width into two even halves.
  const half = Math.floor(Math.min(496, viewportWidth) / 2) * 2;
  return 2 * half + 8;
}

/**
 * The name a scenario's GIFs go by: its own, or its file's.
 */
export function scenarioName(file: string, name: unknown) {
  return typeof name === 'string' ? name : file.replace(/^.*[\\/]/, '').replace(/\.[^.]*$/, '');
}
