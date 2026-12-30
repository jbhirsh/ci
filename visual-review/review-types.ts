// What a review reads and writes through, and what it hands on.

import type { GifRef } from './before-after/gifs.ts';
import type { Line } from './table.ts';
import type { Pixels } from '../lib/pixels.ts';
import type { Api } from '../lib/comment.ts';
import type { Record as RecordLine } from './record.ts';

/** What a review needs from GitHub and the runner. */
export type Io = {
  /** owner/name */
  repo: string;
  /** the default branch */
  main: string;
  /** the Actions token's REST API */
  api: Api;
  /** the app the rule takes `PR / Visual changes` from, when not Actions (lib/status-source.ts) */
  statusApp?: () => number | undefined;
  /** whether the rule still requires the old name (verdict.ts); unknown posts it */
  oldName?: () => boolean;
  /** that app's token, to post with */
  appToken?: string;
  /** the event ticked a box, or a description run finished (run.ts) */
  ticked?: boolean;
  graphql: (query: string, variables: Record<string, string | number | boolean>) => unknown;
  /**
   * downloads a run's visual-shots artifact into `dir`: 'none' if none, 'expired' if gone. Other
   * failures throw, never passing for "no shots"
   */
  artifact: (runId: number, dir: string) => 'ok' | 'none' | 'expired';
  /** writes what the attach job reads: the hand-off and the pictures */
  handoff: (handoff: Handoff, files: { name: string; bytes: Buffer }[]) => void;
  /** BOT_PR_TOKEN's account, whose upload comments (before ci#144) count */
  uploader: string;
  /**
   * enable.ts, for one PR. Dependabot's npm bumps get auto-merge (BOT_PR_TOKEN) only after "No
   * visual changes". status.ts never reads that as acceptance.
   */
  enable: (number: number) => string;
  /** asks for the before-and-after page, built once the review is done; none where it can't be uploaded */
  page?: (request: PageRequest) => void;
  pixels: Pixels;
  /** epoch seconds */
  now: () => number;
  log: (line: string) => void;
};

/** What the before-and-after page is made from (before-after/publish.ts). */
export type PageRequest = {
  kind: Target['kind'];
  number: number;
  run: number;
  rows: Line[];
  /** the GIFs the description shows */
  gifs: GifRef[];
  /** main's shots, and the PR's */
  before: string;
  after: string;
  /** more pictures than the table holds, and the run that has them all */
  over: boolean;
  runUrl: string;
};

/** One review to do: a PR's or a mockup's screenshot run. */
export type Target = { kind: 'pr' | 'issue'; number: number; run: number };

/** What the review hands the attach job (attach.ts), as `attach.json` beside the pictures. */
export type Handoff = {
  version: 1;
  kind: 'pr' | 'issue';
  number: number;
  /** the run's head, which a PR's must still be */
  head: string;
  /** the screenshot run */
  run: number;
  record: Omit<RecordLine, 'assets'>;
  /** the finished section; with pictures, each referenced by its local path (`src="./01.png"`) */
  section: string;
  /** the files to upload, in pick's order */
  pictures: string[];
  /** with no pictures, the record's attachment ids */
  assets: string[];
  /** the upload comments (node ids) attach hides */
  legacy: string[];
};

/**
 * Upload form version: bump on form changes (table.ts, describe.ts). 4: pictures in description
 * (ci#144). 5: views folded (ci#225). 6: widths fit screens. 7: new views in one row.
 */
export const UPLOAD_FORMAT = 7;
