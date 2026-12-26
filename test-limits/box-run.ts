// The PR changes action's step that keeps the box (box.ts). Reads GITHUB_REPOSITORY, NUMBER and
// GH_TOKEN, and writes with WRITE_TOKEN, else UPLOAD_TOKEN, else GH_TOKEN. Only a person's or an
// app's edit starts the description check again.

import { ghApi } from '../lib/comment.ts';
import type { Api } from '../lib/comment.ts';
import { isMain } from '../lib/entry.ts';
import { prTarget } from '../lib/github.ts';
import { withBox } from './box.ts';
import { newExceptions } from './pr.ts';

/**
 * Writes the box when the description needs it.
 *
 * @returns whether it wrote
 */
export function main(
  env: Record<string, string | undefined>,
  api: Api = ghApi,
  log: (line: string) => void = console.log,
): boolean {
  const { repo, number } = prTarget(env);
  // no child process inherits a write token
  const token = env.WRITE_TOKEN || env.UPLOAD_TOKEN || '';
  delete env.WRITE_TOKEN;
  delete env.UPLOAD_TOKEN;
  const exceptions = newExceptions(api, repo, number);
  const issue = `repos/${repo}/issues/${number}`;
  // read just before the write, so an edit made meanwhile isn't lost
  const body = String((api('GET', issue) as { body?: string | null }).body ?? '');
  const next = withBox(body, exceptions);
  if (next === body) return false;
  try {
    api('PATCH', issue, { body: next }, token ? { token } : {});
  } catch (error) {
    // a fork gets no token that may write
    if (!/HTTP 403/.test(error instanceof Error ? error.message : String(error))) throw error;
    log(
      `::notice::test-limits: this PR's description can't be written, so add its box by hand:\n${withBox('', exceptions)}`,
    );
    return false;
  }
  log(`test-limits: the description lists ${exceptions.length} new slow tests.`);
  return true;
}

if (isMain(import.meta.url)) {
  main(process.env);
}
