// Posts what a stopped run had found, as one comment on the PR, so it gets addressed. A later
// stopped run rewrites it. The job's token needs `pull-requests: write`, and without it this only
// warns.
//
// Usage, in the app's checkout: node survivors.ts <pr> <commit>

import path from 'node:path';
import { appRoot } from '../lib/app.ts';
import { MAX_CHARS, findComment, ghApi } from '../lib/comment.ts';
import type { Api } from '../lib/comment.ts';
import { isMain } from '../lib/entry.ts';
import { must } from '../lib/must.ts';
import { RESULTS } from './caught.ts';
import { MOST_MINUTES } from './limit.ts';
import { parseReport, readText, relativeName } from './report.ts';
import type { Report } from './report.ts';
import { readSurvived, withoutKnown } from './verdict.ts';

export const MARKER = '<!-- mutation-survivors -->';

/** One line for each mutant in `results` that no test caught. */
export function findings(results: Report, cwd: string) {
  return Object.entries(results.files ?? {}).flatMap(([name, { mutants }]) => {
    const missed = mutants?.filter(({ status }) => status === 'Survived' || status === 'NoCoverage');
    return (missed ?? []).map(({ mutatorName, replacement, location }) => {
      const code = (replacement ?? '').replaceAll(/\s+/g, ' ').replaceAll('`', "'").slice(0, 100);
      return `- [ ] \`${relativeName(name, cwd)}:${location?.start?.line}\` ${mutatorName}: \`${code}\``;
    });
  });
}

export function body(lines: string[], commit: string) {
  const head = [
    MARKER,
    `**Mutation testing stopped at ${MOST_MINUTES} minutes** on ${commit.slice(0, 10)}. ` +
      `It had found ${lines.length} mutant(s) that no test catches. Add or tighten a test for each.`,
    '',
  ];
  const kept: string[] = [];
  for (const line of lines) {
    if ([...head, ...kept, line].join('\n').length > MAX_CHARS - 100) break;
    kept.push(line);
  }
  const rest = lines.length - kept.length;
  return [...head, ...kept, ...(rest > 0 ? [`- and ${rest} more`] : [])].join('\n');
}

/** The command line. Returns the exit code. */
export function main([pr, commit]: string[], root: string = appRoot(), api: Api = ghApi) {
  const results = parseReport(readText(path.join(root, RESULTS)));
  const lines = results ? findings(withoutKnown(results, readSurvived(root), root), root) : [];
  if (lines.length === 0) {
    console.log('No surviving mutant to post.');
    return 0;
  }
  const repo = must(process.env.GITHUB_REPOSITORY);
  const text = { body: body(lines, must(commit)) };
  try {
    const earlier = findComment(api, repo, Number(pr), MARKER);
    if (earlier) api('PATCH', `repos/${repo}/issues/comments/${earlier.id}`, text);
    else api('POST', `repos/${repo}/issues/${Number(pr)}/comments`, text);
    console.log(`Posted ${lines.length} surviving mutant(s) on the PR.`);
  } catch (error) {
    console.log(`::warning::Could not post the surviving mutants: ${String(error)}`);
    console.log(text.body);
  }
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
