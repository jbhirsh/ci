// Fails a PR whose commits break shared commit-message rules a script can judge
// (claude-rules/CLAUDE.md, "Commits"). Imperative mood and saying why are left
// to the author. Dependabot's commits are exempt; autofix's aren't. Run as
// commits/action.yml does:
//
//     node check.ts    GH_TOKEN, PR_NUMBER, GITHUB_REPOSITORY

import { execFileSync } from 'node:child_process';
import { isMain } from '../lib/entry.ts';

/** One commit as the check reads it. */
export type Commit = {
  /** the short SHA, for the annotation */
  sha: string;
  /** the author's GitHub login ('' when GitHub knows none) */
  login: string;
  /** how many parents it has */
  parents: number;
  /** the whole message */
  message: string;
};

const SQUASH_ME = /^((fixup|squash|amend)!|(wip|oops)([^a-z]|$))/i;
/** A subject that is only a reply to review: it belongs in the reviewed commit. Anchored, so a subject naming more passes. */
const REVIEW_REPLY =
  /^((address(es|ed|ing)?|appl(y|ies|ied|ying)|respond(s|ed|ing)? to) (the |all )?((code|pr|claude|copilot) )?(review|feedback|suggestions?|comments?|nits?)( (feedback|comments?|suggestions?|nits?))?( from (code )?review)?|appl(y|ied) suggestions? from @\S+|fix(es)? from (code )?review|((code|pr|claude|copilot) )?review (feedback|comments|fixes|changes|nits)|pr (feedback|comments))\.?$/i;
/** A patch-up that is the whole subject: "Fix typo", "Fix lint", "Fixed tests." */
const BARE_PATCH_UP =
  /^(fix(es|ed)?|correct(s|ed)?)( (a|the|some|more))? (typos?|spelling|lint(ing)?( errors| warnings)?|warnings|format(ting)?|prettier|types?|type errors|typecheck|tests?|ci|build)\.?$/i;
const TRAILER = /^[A-Za-z][A-Za-z-]*: /;
const KNOWN_TRAILER = /^(co-authored-by|signed-off-by|claude-session): /;

/**
 * The body, minus a closing trailer block. A last paragraph of "Key: value" lines counts as trailers after a body,
 * or when naming a known one. So "Why: ..." still counts.
 */
export function body(message: string): string {
  const rest = message.split('\n').slice(2).join('\n');
  const paragraphs = rest.split(/\n{2,}/).filter((p) => p.replace(/\n/g, '') !== '');
  const last = paragraphs.at(-1);
  if (last !== undefined) {
    const lines = last.split('\n').filter((line) => line !== '');
    const allTrailers = lines.every((line) => TRAILER.test(line));
    const known = lines.some((line) => KNOWN_TRAILER.test(line.toLowerCase()));
    if (allTrailers && (paragraphs.length > 1 || known)) paragraphs.pop();
  }
  return paragraphs.join('\n\n');
}

// A subject naming its change ("Fix typo in the README") passes: it can be a PR's whole point.

/**
 * What's wrong with one commit's message: nothing for Dependabot's, and for
 * a merge commit only that it is one.
 */
export function problems(commit: Commit): string[] {
  if (commit.login === 'dependabot[bot]') return [];
  if (commit.parents > 1) return ['merge commit. Rebase onto main instead of merging it in.'];
  const [subject = '', second = ''] = commit.message.split('\n');
  const found: string[] = [];
  // Characters, not UTF-16 units: an emoji is one.
  const length = [...subject].length;
  if (length > 72) found.push(`subject is ${length} characters; the limit is 72.`);
  if (SQUASH_ME.test(subject) || REVIEW_REPLY.test(subject)) {
    found.push('squash this into the commit it patches.');
  } else if (BARE_PATCH_UP.test(subject)) {
    found.push('say what it changes, or squash it into the commit it patches.');
  }
  if (second !== '') found.push('the subject needs a blank line after it.');
  if (body(commit.message) === '') {
    found.push('no body. Add one explaining why the change is needed.');
  }
  return found;
}

/**
 * The GitHub annotations for every problem in these commits.
 */
export function annotations(commits: Commit[]): string[] {
  return commits.flatMap((commit) => {
    const subject = commit.message.split('\n')[0];
    return problems(commit).map((problem) => `::error title=Commit ${commit.sha}::"${subject}": ${problem}`);
  });
}

/**
 * Reads one line of `gh api … --jq '.[] | {…} | @json'` output.
 *
 */
export function parseCommit(line: string): Commit {
  const value: unknown = JSON.parse(line);
  const record = value as Record<string, unknown> | null;
  if (
    typeof record?.sha !== 'string' ||
    typeof record.login !== 'string' ||
    typeof record.parents !== 'number' ||
    typeof record.message !== 'string'
  ) {
    throw new Error(`unexpected commit from the API: ${line}`);
  }
  return {
    sha: record.sha,
    login: record.login,
    parents: record.parents,
    message: record.message,
  };
}

/**
 * The PR's commits, read through `gh` (`run` takes gh's arguments and
 * returns its stdout). Paginated, so a long PR is read whole.
 */
export function prCommits(repo: string, pr: string, run: (args: string[]) => string): Commit[] {
  const out = run([
    'api',
    '--paginate',
    `repos/${repo}/pulls/${pr}/commits`,
    '--jq',
    '.[] | {sha: .sha[0:7], login: (.author.login // ""), parents: (.parents | length), message: .commit.message} | @json',
  ]);
  return out
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map(parseCommit);
}

/**
 * Runs the check and returns the exit code, printing as it goes.
 */
export function main(
  env: Record<string, string | undefined>,
  run: (args: string[]) => string,
  print: (line: string) => void = console.log,
) {
  const { GITHUB_REPOSITORY: repo, PR_NUMBER: pr } = env;
  if (!repo || !pr) throw new Error('GITHUB_REPOSITORY and PR_NUMBER are needed');
  const errors = annotations(prCommits(repo, pr, run));
  for (const line of errors) print(line);
  if (errors.length > 0) {
    print('Reword with `git rebase -i origin/main`, then force-push the branch.');
    return 1;
  }
  print('All commit messages pass.');
  return 0;
}

if (isMain(import.meta.url)) {
  const gh = (args: string[]) => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  process.exitCode = main(process.env, gh);
}
