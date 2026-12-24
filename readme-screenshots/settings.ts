// The README screenshot bot's settings, `readme-screenshots` in .github/ci.json. `dir` is the
// screenshots folder. A change to `shows` files (less `ignore`) retakes them, so list the capture
// scripts too. `source` describes how, for the PR.

import { globList } from '../lib/match.ts';

export const BRANCH = 'bot/readme-screenshots';
export const DEFAULT_DIR = 'docs/screenshots';
export const DEFAULT_SHOWS = ['src/**', 'index.html', 'public/**'];
export const DEFAULT_IGNORE = ['**/*.test.*', '**/__tests__/**', 'src/test/**'];
export const DEFAULT_SOURCE = 'a fresh capture of the app';

/**
 * Differing-pixel share that replaces a screenshot: hinting, map tiles and song progress move a
 * few; real changes far more.
 */
export const CHANGED_RATIO = 0.005;

export type Settings = {
  dir: string;
  shows: string[];
  ignore: string[];
  source: string;
};

/**
 * The settings, checked, with the defaults filled in.
 */
export function settings(config: Record<string, unknown>): Settings {
  const { dir = DEFAULT_DIR, source = DEFAULT_SOURCE } = config;
  if (typeof dir !== 'string' || dir === '' || dir.startsWith('/') || dir.split('/').includes('..')) {
    throw new Error('.github/ci.json: readme-screenshots.dir must be a folder in the checkout');
  }
  if (typeof source !== 'string' || source.trim() === '') {
    throw new Error('.github/ci.json: readme-screenshots.source must be text');
  }
  return {
    dir: dir.replace(/\/+$/, ''),
    shows: globList(config.shows, 'readme-screenshots.shows', DEFAULT_SHOWS),
    ignore: globList(config.ignore, 'readme-screenshots.ignore', DEFAULT_IGNORE),
    source,
  };
}

/**
 * Whether a file name is one this bot may write: a PNG directly in the
 * screenshots folder, no path. Names cross from the capture job to the job
 * holding the token, so they're checked on both sides.
 */
export function isShotName(name: string) {
  return /^[\w][\w.-]*\.png$/.test(name);
}
