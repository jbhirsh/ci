// What the unit and integration tests of workflow share.

import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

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
 * A Node gh on PATH: `--version`, `pr view` from a file, and `pr edit` turning `--attach` references into links.
 */
export function fakeGh(version: string) {
  const bin = folder({});
  const state = path.join(bin, 'body.md');
  const headFile = path.join(bin, 'head');
  writeFileSync(state, 'What changes.');
  writeFileSync(headFile, 'a'.repeat(40));
  const script = path.join(bin, 'gh');
  writeFileSync(
    script,
    `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log(${JSON.stringify(`gh version ${version} (2026-09-01)`)}); process.exit(0); }
if (args[1] === 'view') { console.log(JSON.stringify({ body: fs.readFileSync(${JSON.stringify(state)}, 'utf8'), headRefOid: fs.readFileSync(${JSON.stringify(headFile)}, 'utf8') })); process.exit(0); }
let body = fs.readFileSync(args[args.indexOf('--body-file') + 1], 'utf8');
args.forEach((arg, i) => {
if (args[i - 1] === '--attach') body = body.replaceAll('](' + arg + ')', '](https://github.com/user-attachments/assets/id-' + i + ')');
});
fs.writeFileSync(${JSON.stringify(state)}, body);
`,
  );
  chmodSync(script, 0o755);
  process.env.PATH = `${bin}${path.delimiter}${saved.PATH}`;
  return {
    body: () => readFileSync(state, 'utf8'),
    setBody: (text: string) => writeFileSync(state, text),
    setHead: (sha: string) => writeFileSync(headFile, sha),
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
