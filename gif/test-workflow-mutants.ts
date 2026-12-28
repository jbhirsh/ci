// What the unit and integration tests of workflow-mutants share.

import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { main, writeManifest } from './workflow.ts';

export const GIF = 'GIF89a…';

export const HEAD = 'a'.repeat(40);

export function folder(files: Record<string, string>) {
  const root = mkdtempSync(path.join(tmpdir(), 'pr-gif-mutants-'));
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), content);
  }
  return root;
}

export const saved = { APP_ROOT: process.env.APP_ROOT };

export function app(gif: Record<string, unknown>) {
  const root = folder({ '.github/ci.json': JSON.stringify({ gif }) });
  process.env.APP_ROOT = root;
  return root;
}

export const event = {
  id: 5,
  event: 'pull_request',
  conclusion: 'failure',
  head_sha: HEAD,
  head_branch: 'feature',
  html_url: 'https://github.com/o/r/actions/runs/5',
  head_repository: { full_name: 'o/r', owner: { login: 'o' } },
  pull_requests: [{ number: 12 }],
};
export const pull = {
  number: 12,
  state: 'open',
  body: '',
  head: { sha: HEAD, repo: { full_name: 'o/r' } },
};

/** The workflow_run event's file and an api answering by the endpoint's start. */
export function world(
  run: Record<string, unknown> | null,
  answers: Record<string, unknown> = {},
  extra: Record<string, string> = {},
) {
  const dir = folder({});
  const eventPath = path.join(dir, 'event.json');
  writeFileSync(eventPath, JSON.stringify(run ? { workflow_run: run } : {}));
  const calls: string[][] = [];
  const api = (args: string[]) => {
    calls.push(args);
    if (args[0] === '-X') return '{}';
    const endpoint = args.find((a) => a.startsWith('repos/')) ?? '';
    const key = Object.keys(answers)
      .sort((a, b) => b.length - a.length)
      .find((k) => endpoint.startsWith(k));
    if (!key) throw new Error(`no answer for ${endpoint}`);
    const value = answers[key];
    return typeof value === 'string' ? value : JSON.stringify(value);
  };
  const output = path.join(dir, 'output');
  const env = {
    GITHUB_EVENT_PATH: eventPath,
    GITHUB_REPOSITORY: 'o/r',
    GITHUB_OUTPUT: output,
    GITHUB_RUN_ID: '77',
    GITHUB_SERVER_URL: 'https://github.com',
    ...extra,
  };
  const text = () => readFileSync(output, 'utf8');
  const outputs = () =>
    Object.fromEntries(
      text()
        .trim()
        .split('\n')
        .map((line) => line.split(/=(.*)/s).slice(0, 2) as [string, string]),
    );
  const logs: string[] = [];
  const check = () => main(['check'], { env, api, log: (l) => logs.push(l) });
  return { api, calls, env, outputs, text, logs, check };
}

export const attachEnv = {
  PR: '12',
  GH_TOKEN: 'token',
  GITHUB_REPOSITORY: 'o/r',
  AUTOMATIC: 'true',
  HEAD_SHA: HEAD,
};
export const manifestFile = (m: Partial<Parameters<typeof writeManifest>[0]> = {}) =>
  writeManifest({ pr: 12, head: HEAD, automatic: true, recorded: ['sheet'], failed: [], ...m });
