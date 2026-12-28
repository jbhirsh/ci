// What the unit and integration tests of workflow share.

import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { program } from '../lib/test-programs.ts';

export const GIF = 'GIF89a…';

/**
 * A folder holding `files` (path → content).
 */
export function folder(files: Record<string, string>) {
  const root = mkdtempSync(path.join(tmpdir(), 'pr-gif-workflow-'));
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), content);
  }
  return root;
}

export const saved = { APP_ROOT: process.env.APP_ROOT, PATH: process.env.PATH };

/**
 * A gh for attaching, in this process: `--version`, `pr view`, and `pr edit` turning `--attach`
 * references into links, less what `opts` breaks.
 */
export function attachingGh(opts: { link?: boolean; fail?: boolean; drop?: boolean } = {}) {
  const pr = { body: 'What changes.', head: 'a'.repeat(40) };
  program('gh', (args) => {
    if (args[0] === '--version') return 'gh version 2.103.3 (2026-09-01)\n';
    if (opts.fail) return { status: 1, stderr: 'gh broke\n' };
    if (args[1] === 'view') return JSON.stringify({ body: pr.body, headRefOid: pr.head });
    let body = readFileSync(args[args.indexOf('--body-file') + 1], 'utf8');
    args.forEach((arg, i) => {
      if (args[i - 1] !== '--attach' || opts.link === false) return;
      body = body.replaceAll(`](${arg})`, `](https://github.com/user-attachments/assets/id-${i})`);
    });
    pr.body = opts.drop ? 'Dropped.' : body;
    return '';
  });
  return {
    body: () => pr.body,
    setBody: (text: string) => void (pr.body = text),
    setHead: (sha: string) => void (pr.head = sha),
  };
}

export const head = 'a'.repeat(40);

export const dropping = {
  PR: '12',
  GH_TOKEN: 'token',
  GITHUB_REPOSITORY: 'o/r',
  AUTOMATIC: 'true',
  RECORD: 'false',
  HEAD_SHA: head,
};
