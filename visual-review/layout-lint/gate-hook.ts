// A Claude Code `PreToolUse` hook for the Artifact tool and artifacts-server publishes (ci#250), beside the
// push hook in `sync/claude/settings.json`. It holds back review pages not worth a publish.
//
// It allows whatever it can't read or work out: a speed bump, not a lock.
//
// The account is capped at 200 publishes a day (hit 2026-12-03; resets midnight UTC). So each feedback round
// publishes once.

import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { markPublished, problems, readGate } from './gate.ts';
import { pageStampOf } from './page-lint.ts';
import { hashOf, stampOf } from './stamps.ts';
import { isMain } from '../../lib/entry.ts';
import { must } from '../../lib/must.ts';

/**
 * A generated page's `layout-lint-review` meta names its page id. `gate.json` must name it, with
 * clean current passes and a new round.
 */
const MARKER = /<meta\s+name="layout-lint-review"\s+content="([\w-]+)"/;
/**
 * Publishes and blocks are logged here (LAYOUT_LINT_PUBLISH_LOG overrides). An unwritable log never
 * blocks.
 */
const LOG = '/mnt/project-files/logs/artifact-publishes.log';

export type Verdict = { code: number; message: string; log?: string };

/**
 * What a publish sends: the page's path, its html (`publish_version`), or null for non-publishes.
 * Those include reads, assets, removals and `edit_version`. Apps' Artifact tool uses `file_path`;
 * `publish_files` uses `files`.
 */
function publishedPage(tool = '', t: Record<string, unknown> = {}): string | { content: string } | null {
  if (tool === 'Artifact') {
    if ((t.action ?? 'publish') !== 'publish' || t.asset || typeof t.file_path !== 'string') {
      return null;
    }
    return t.file_path;
  }
  if (/^mcp__.*artifacts__publish_files$/.test(tool)) {
    const index = Array.isArray(t.files)
      ? (t.files as { as?: unknown; path?: unknown }[]).find((f) => f.as === 'index.html')
      : undefined;
    return typeof index?.path === 'string' ? index.path : null;
  }
  // what is not text is no page to lint, so it is let through
  if (/^mcp__.*artifacts__publish_version$/.test(tool))
    return typeof t.content === 'string' ? { content: t.content } : null;
  return null;
}

/**
 * An edit of a live page by replaced text: the artifacts server's `edit_version`, or the Artifact tool's
 * `edit`. `edit_version` is held, as nobody linted its result.
 */
function editsByText(tool = '', t: Record<string, unknown> = {}): boolean {
  if (tool === 'Artifact') return t.action === 'edit';
  return /^mcp__.*artifacts__edit_version$/.test(tool);
}

/** The hook's verdict for the JSON Claude Code sends on stdin. */
export function verdict(input: string): Verdict {
  let event: { tool_name?: string; tool_input?: Record<string, unknown> };
  try {
    event = JSON.parse(input) as typeof event;
  } catch {
    return { code: 0, message: '' };
  }
  if (editsByText(event.tool_name, event.tool_input ?? undefined))
    return block(
      '',
      'an edit by replaced text, which makes a page nobody linted (the live page is not on disk to check)',
      'change the page file, run `node <ci clone>/visual-review/layout-lint/cli.ts check-page <the page file>` (even for a text-only change), fix what it prints, and publish that file unchanged with `publish_files`',
    );
  const target = publishedPage(event.tool_name, event.tool_input ?? undefined);
  if (target === null) return { code: 0, message: '' };
  if (typeof target !== 'string') return sentAsText(target.content);
  return fileVerdict(target);
}

/** `publish_version` sends the html itself, with no folder for the gate to be read from. */
function sentAsText(content: string): Verdict {
  const marked = MARKER.exec(content);
  if (!marked) return unmarked(hashOf(content));
  return block(
    must(marked[1]),
    'a review page sent as text, so its gate cannot be read',
    "publish it with `publish_files`, naming the page folder's index.html, so the gate beside it can be checked",
  );
}

/** A page published from a file, judged by the gate beside it. */
function fileVerdict(file: string): Verdict {
  if (!/\.html?$/i.test(file) || !existsSync(file)) return { code: 0, message: '' };
  const dir = path.dirname(file);
  let page: string | undefined;
  try {
    page = MARKER.exec(readFileSync(file, 'utf8'))?.[1];
  } catch {
    return { code: 0, message: '' };
  }
  const gate = readGate(dir);
  if (!page) return handMade(file, dir, gate);
  return gated(file, dir, { page, gate });
}

/** An unmarked page beside a gate or lint results is hand-made: back to the generator. */
function handMade(file: string, dir: string, gate: ReturnType<typeof readGate>): Verdict {
  // a page that was linted clean, unchanged, is let through even beside a review page's results
  if (stampOf(pageStampOf(file))?.clean) return unmarked(pageStampOf(file));
  const results = existsSync(dir) && readdirSync(dir).some((f) => f.endsWith('-lint.json'));
  if (!gate && !results) return unmarked(pageStampOf(file));
  return block(
    '',
    'a review page not made by the generator',
    'make it with `node <ci clone>/visual-review/layout-lint/cli.ts page <dir>`: it checks the gate and marks the page',
  );
}

/** A generator's page is let out once for each round, and only while its passes are clean. */
function gated(
  file: string,
  dir: string,
  { page, gate }: { page: string; gate: ReturnType<typeof readGate> },
): Verdict {
  if (!gate || gate.page !== page)
    return block(page, 'no gate.json beside it names this page', 'run the lint and make the page again');
  const stuck = problems(dir, gate, gate.kind);
  if (stuck.length) return block(page, 'its passes are not clean and current', stuck.join('; '));
  // the page was linted by the generator, and has not been edited since
  if (gate.pageStamp !== pageStampOf(file) || !gate.pageClean)
    return block(
      page,
      'the page was edited since the generator linted it, or its own lint found something',
      'make the page again with the generator and fix what it prints',
    );
  if (gate.round <= gate.published)
    return block(
      page,
      `round ${gate.round} was already published`,
      'the account is capped at 200 artifact publishes a day: wait for the owner to press Done, then run `round`, fix everything and publish once',
    );
  markPublished(dir, gate);
  return { code: 0, message: '', log: `${page} allowed round ${gate.round}` };
}

/**
 * A non-review page must be `check-page`d (stamps.ts) and unchanged since. One sent as text is told to publish from
 * its file, so the linted hash matches.
 */
function unmarked(hash: string): Verdict {
  const seen = stampOf(hash);
  if (seen?.clean) return { code: 0, message: '', log: `- allowed ${hash} (linted)` };
  return block(
    '',
    seen ? 'the page was linted and had findings' : 'the page was never linted, or was edited since',
    'run `node <ci clone>/visual-review/layout-lint/cli.ts check-page <the page file>`, fix what it prints, and publish that file unchanged with `publish_files`',
  );
}

function block(page: string, why: string, how: string): Verdict {
  return {
    code: 2,
    message: `Publish held: ${why}. ${how}.`,
    log: `${page || '-'} blocked ${why}`,
  };
}

/** Appends a line to the log; a log that can't be written is ignored. */
export function logLine(
  line: string,
  session = process.env.CLAUDE_SESSION_ID ?? '-',
  file = process.env.LAYOUT_LINT_PUBLISH_LOG ?? LOG,
) {
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    appendFileSync(file, `${new Date().toISOString()} ${session} ${line}\n`);
  } catch {
    // audit only
  }
}

/**
 * The hook as a process: the verdict for `read`'s event (stdin), its log line, message and exit code.
 * Unreadable input allows the call, saying so.
 */
export function run(
  read: () => string,
  log: (line: string) => void = logLine,
  say: (message: string) => void = console.error,
): number {
  let v: Verdict = { code: 0, message: '' };
  try {
    v = verdict(read());
  } catch (e) {
    say(`artifact hook skipped: ${(e as Error).message}`);
  }
  if (v.log) log(v.log);
  if (v.message) say(v.message);
  return v.code;
}

/* v8 ignore start: the process's own end */
if (isMain(import.meta.url)) process.exitCode = run(() => readFileSync(0, 'utf8'));
/* v8 ignore stop */
