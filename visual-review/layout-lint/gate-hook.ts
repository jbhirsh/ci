// A Claude Code `PreToolUse` hook for the Artifact tool and the artifacts server's publish calls (ci#250), beside the push hook in
// `sync/claude/settings.json`. It holds a review page back until it is worth a publish:
//
//   - the account is capped at 200 artifact publishes a day (hit 2026-12-03, resets at midnight
//     UTC), so a review page is published once for each round of the owner's feedback: while she
//     comments nothing changes, and when she presses Done the agent runs `round`, fixes
//     everything and publishes once;
//   - a page the generator wrote carries `<meta name="layout-lint-review" content="<page id>">`;
//     the hook needs the `gate.json` beside it to name that page, its passes to be clean and
//     current (gate.ts), and its round to be above the round it was last published in;
//   - a page with no marker but a gate or lint results beside it is a hand-made review page, and is
//     sent back to the generator. A page with neither is not a review page and is left alone.
//
// Every publish and every block is appended to `/mnt/project-files/logs/artifact-publishes.log`
// (override: LAYOUT_LINT_PUBLISH_LOG), and a log that can't be written never blocks. Like the push
// hook it allows whatever it can't read or work out: it is a speed bump, not a lock.

import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { markPublished, problems, readGate } from './gate.ts';
import { pageStampOf } from './page-lint.ts';

const MARKER = /<meta\s+name="layout-lint-review"\s+content="([\w-]+)"/;
export const LOG = '/mnt/project-files/logs/artifact-publishes.log';

export type Verdict = { code: number; message: string; log?: string };

/**
 * What a publish sends: the page's file path, the html itself (`publish_version`), or null when
 * the call is no publish of a page (a read, a list, an asset upload, a removal, an edit by
 * replaced text). The Artifact tool of the Claude apps takes `file_path`; the artifacts
 * server's `publish_files` names its pages in `files`.
 */
function publishedPage(
  tool: string | undefined,
  t: Record<string, unknown> | undefined,
): string | { content: string } | null {
  if (tool === 'Artifact') {
    const action = t?.action ?? 'publish';
    if (action !== 'publish' || t?.asset || typeof t?.file_path !== 'string') return null;
    return t.file_path;
  }
  if (tool !== undefined && /^mcp__.*artifacts__publish_files$/.test(tool)) {
    const files = Array.isArray(t?.files) ? (t.files as { as?: unknown; path?: unknown }[]) : [];
    const index = files.find((f) => f.as === 'index.html');
    return typeof index?.path === 'string' ? index.path : null;
  }
  if (tool !== undefined && /^mcp__.*artifacts__publish_version$/.test(tool)) {
    return typeof t?.content === 'string' ? { content: t.content } : null;
  }
  return null;
}

/** The hook's verdict for the JSON Claude Code sends on stdin. */
export function verdict(input: string): Verdict {
  let event: { tool_name?: string; tool_input?: Record<string, unknown> };
  try {
    event = JSON.parse(input);
  } catch {
    return { code: 0, message: '' };
  }
  const t = event.tool_input;
  const target = publishedPage(event.tool_name, t);
  if (target === null) return { code: 0, message: '' };
  if (typeof target !== 'string') {
    // `publish_version` sends the html itself, with no folder for the gate to be read from
    if (!MARKER.test(target.content)) return { code: 0, message: '' };
    return block(
      MARKER.exec(target.content)?.[1] ?? '',
      'a review page sent as text, so its gate cannot be read',
      "publish it with `publish_files`, naming the page folder's index.html, so the gate beside it can be checked",
    );
  }
  const file = target;
  if (!/\.html?$/i.test(file) || !existsSync(file)) return { code: 0, message: '' };
  const dir = path.dirname(file);
  let page: string | undefined;
  try {
    page = MARKER.exec(readFileSync(file, 'utf8'))?.[1];
  } catch {
    return { code: 0, message: '' };
  }
  const gate = readGate(dir);
  if (!page) {
    const results = existsSync(dir) && readdirSync(dir).some((f) => f.endsWith('-lint.json'));
    if (!gate && !results) return { code: 0, message: '' };
    return block(
      '',
      'a review page not made by the generator',
      'make it with `node <ci clone>/visual-review/layout-lint/cli.ts page <dir>`: it checks the gate and marks the page',
    );
  }
  if (!gate || gate.page !== page)
    return block(
      page,
      'no gate.json beside it names this page',
      'run the lint and make the page again',
    );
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

/* v8 ignore start: the process's own ends */
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let v: Verdict = { code: 0, message: '' };
  try {
    v = verdict(readFileSync(0, 'utf8'));
  } catch (e) {
    console.error(`artifact hook skipped: ${(e as Error).message}`);
  }
  if (v.log) logLine(v.log);
  if (v.message) console.error(v.message);
  process.exitCode = v.code;
}
/* v8 ignore stop */
