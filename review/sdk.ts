// Claude Review's pass on the Agent SDK (jbhirsh/ci#68). It runs on the Claude subscription first
// when there is a token for it, then on API credit. Writes the execution file.
//
// CLI, run from the app's checkout:
//
//     node sdk.ts
//       PROMPT          the rendered prompt (render.ts)
//       MAX_TURNS       the turn cap
//       ADVISOR         the advisor model, or empty
//       CI_DIR          this repo's checkout (SHARED_CI)
//       REPO, PR, BASE_REF, HEAD_SHA   the PR
//       GH_TOKEN        the job's token, for the posting tools
//       OUT_FILE        the execution file: last attempt only, for coverage
//       RUNNER_TEMP     for the OIDC token file and the SDK's own files
//       the federation variables (ANTHROPIC_FEDERATION_RULE_ID,
//       _ORGANIZATION_ID, _SERVICE_ACCOUNT_ID, _WORKSPACE_ID) or
//       ANTHROPIC_API_KEY, and the Actions OIDC variables
//       CLAUDE_CODE_OAUTH_TOKEN   the subscription to run on first, or empty
//
// Outputs: `execution_file`, `limit_file` (the stopped subscription attempt), `stopped`, `fallback`,
// `turns`. Exits 1 when the pass didn't finish.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setOutput, summary } from '../lib/actions.ts';
import { createGuard } from './guard.ts';
import { github } from './github.ts';
import { signedIn } from './identity.ts';
import * as tools from './tools.ts';
import { z } from 'zod';
import type { Fetch } from './github.ts';
import type { Context, Result } from './tools.ts';
import type { Options } from '@anthropic-ai/claude-agent-sdk';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { isMain } from '../lib/entry.ts';
import { sdkRun } from '../lib/sdk-run.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** The built-in tools the reviewer has. */
export const BUILT_IN = ['Read', 'Grep', 'Glob', 'WebSearch', 'WebFetch'];
/** Built-in tools it never has, refused by name as well as by the guard. */
export const DISALLOWED = ['Bash', 'Edit', 'Write', 'NotebookEdit', 'Agent'];
/** The environment every attempt's process gets, besides its credential. */
const ENV_ALLOWED = ['PATH', 'HOME', 'LANG', 'TMPDIR'];
/** The federation variables, the API attempt's credential without a key. */
const FEDERATION = [
  'ANTHROPIC_FEDERATION_RULE_ID',
  'ANTHROPIC_ORGANIZATION_ID',
  'ANTHROPIC_SERVICE_ACCOUNT_ID',
  'ANTHROPIC_WORKSPACE_ID',
];
/** What the retry's prompt adds: the stopped attempt may have posted. */
export const RETRY_NOTE = [
  '',
  'An earlier attempt at this pass stopped at a usage or spend limit,',
  'and may already have left inline comments and a summary on the PR. Read',
  "them with `mcp__review__pr` first, and don't post an inline comment",
  "that's already there.",
].join('\n');

/** how an attempt signs in: the API (a key, or federation), or the owner's Claude subscription */
export type Auth = 'api' | 'subscription';

/**
 * The reviewer's env: allowlist, config folder and exactly one credential, since the CLI picks by
 * precedence. The subscription attempt sees no key, federation IDs or OIDC file, and the API
 * attempt no subscription token.
 */
export function reviewerEnv(
  env: Record<string, string | undefined>,
  { auth, tokenFile, configDir }: { auth: Auth; tokenFile: string | null; configDir: string },
): Record<string, string> {
  const out: Record<string, string> = {};
  const pass = (name: string) => {
    const value = env[name];
    if (value) out[name] = value;
  };
  ENV_ALLOWED.forEach(pass);
  if (auth === 'subscription') {
    pass('CLAUDE_CODE_OAUTH_TOKEN');
  } else if (env.ANTHROPIC_API_KEY) {
    pass('ANTHROPIC_API_KEY');
  } else {
    FEDERATION.forEach(pass);
    if (tokenFile) out.ANTHROPIC_IDENTITY_TOKEN_FILE = tokenFile;
  }
  out.CLAUDE_CONFIG_DIR = configDir;
  out.CLAUDE_AGENT_SDK_CLIENT_APP = 'jbhirsh-ci-review';
  return out;
}

/**
 * A fresh GitHub OIDC token for the Anthropic exchange, from the Actions
 * runtime (the job needs `id-token: write`).
 */
export async function oidcToken(env: Record<string, string | undefined>, fetchImpl: Fetch): Promise<string> {
  const url = env.ACTIONS_ID_TOKEN_REQUEST_URL;
  const bearer = env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  if (!url || !bearer) {
    throw new Error('no GitHub OIDC token: the job needs `permissions: id-token: write`');
  }
  const res = await fetchImpl(`${url}&audience=${encodeURIComponent('https://api.anthropic.com')}`, {
    headers: { authorization: `Bearer ${bearer}` },
  });
  if (!res.ok) throw new Error(`the GitHub OIDC token request failed: ${res.status}`);
  const { value } = (await res.json()) as { value?: unknown };
  if (typeof value !== 'string' || value === '') throw new Error('GitHub gave no OIDC token');
  return value;
}

/** A spent subscription window's `api_error`. Its text ("your 5-hour limit") names no usage limit (BoardGames #320). */
const USAGE_LIMIT = 'usage_limit_reached';

/** What a failed result itself says went wrong. */
function resultErrors(result: ReturnType<typeof lastResult>): string[] {
  if (result?.is_error !== true) return [];
  const said = typeof result.result === 'string' ? [result.result] : [];
  return Array.isArray(result.errors) ? [...said, ...result.errors.map(String)] : said;
}

/** The API errors the assistant's messages carry, and whether one is billing or a usage limit. */
function apiErrors(messages: unknown[]) {
  const errors: string[] = [];
  let billing = false;
  let usage = false;
  for (const m of messages) {
    const message = (m && typeof m === 'object' ? m : {}) as {
      type?: unknown;
      error?: unknown;
      api_error?: unknown;
    };
    if (message.type !== 'assistant' || typeof message.error !== 'string') continue;
    if (message.error === 'billing_error') billing = true;
    if (message.api_error === USAGE_LIMIT) usage = true;
    errors.push(JSON.stringify(m));
  }
  return { errors, billing, usage };
}

/**
 * Why a failed pass stopped, not the PR's fault: credit, spend or usage limit, else null. Read from
 * API errors, never reviewer text. Transient limits and overloads aren't stops.
 *
 * @param messages the pass's messages
 * @param failure what the query threw, or ''
 */
export function stoppedBy(messages: unknown[], failure: string): 'credit' | 'limit' | null {
  const result = lastResult(messages);
  const failed = failure !== '' || result?.is_error === true;
  if (!failed) return null;
  const seen = apiErrors(messages);
  const errors = [failure, ...resultErrors(result), ...seen.errors];
  const billing = seen.billing;
  const usage = seen.usage || (result?.is_error === true && result.api_error === USAGE_LIMIT);
  const text = errors.join('\n');
  if (billing || /credit balance is too low/i.test(text)) return 'credit';
  if (usage || /(spend|spending|usage) limit/i.test(text)) return 'limit';
  return null;
}

/** The API's answer to a credential it refuses: an expired or revoked token, say. */
const REFUSED = /failed to authenticate|authentication_error|\b401\b|invalid x-api-key/i;

/**
 * Whether the API refused the credential (expired or revoked token), so the subscription attempt
 * hands over to the API. Read only from API errors, as stoppedBy does.
 *
 * @param messages the pass's messages
 * @param failure what the query threw, or ''
 */
export function refusedSignIn(messages: unknown[], failure: string): boolean {
  const result = lastResult(messages);
  if (failure === '' && result?.is_error !== true) return false;
  const errors = [failure];
  if (result?.is_error === true && typeof result.result === 'string') errors.push(result.result);
  if (Array.isArray(result?.errors)) errors.push(...result.errors.map(String));
  for (const m of messages) {
    const message = (m && typeof m === 'object' ? m : {}) as { type?: unknown; error?: unknown };
    if (message.type === 'assistant' && typeof message.error === 'string') {
      if (message.error === 'authentication_failed') return true;
      errors.push(JSON.stringify(m));
    }
  }
  return REFUSED.test(errors.join('\n'));
}

/**
 * The last result message of a pass, if any.
 */
export function lastResult(messages: unknown[]): Record<string, unknown> | undefined {
  let result: Record<string, unknown> | undefined;
  for (const m of messages) {
    if ((m as { type?: unknown } | null | undefined)?.type === 'result') {
      result = m as Record<string, unknown>;
    }
  }
  return result;
}

/**
 * The step summary's lines: how a pass ended, its cost and each model's share (advisor included).
 */
export function report(result: Record<string, unknown> | undefined): string {
  if (!result) return 'Claude Review (SDK): the pass gave no result.';
  const cost = typeof result.total_cost_usd === 'number' ? `$${result.total_cost_usd.toFixed(3)}` : 'unknown';
  const lines = [
    `Claude Review (SDK): ${String(result.subtype)}, ${String(result.num_turns)} turns, ${cost}.`,
    '',
    '| Model | Cost | Input | Cache write | Cache read | Output |',
    '| --- | --- | --- | --- | --- | --- |',
  ];
  const usage = (result.modelUsage && typeof result.modelUsage === 'object' ? result.modelUsage : {}) as Record<
    string,
    Record<string, unknown>
  >;
  for (const [model, u] of Object.entries(usage)) {
    const n = (key: string) => (typeof u[key] === 'number' ? String(u[key]) : '');
    const c = typeof u.costUSD === 'number' ? `$${u.costUSD.toFixed(3)}` : '';
    lines.push(
      `| ${model} | ${c} | ${n('inputTokens')} | ${n('cacheCreationInputTokens')} | ${n('cacheReadInputTokens')} | ${n('outputTokens')} |`,
    );
  }
  return lines.join('\n');
}

/**
 * The SDK's query options for one pass.
 */
export function queryOptions({
  sdk,
  ctx,
  guard,
  run,
}: {
  sdk: typeof import('@anthropic-ai/claude-agent-sdk');
  ctx: Context;
  guard: ReturnType<typeof createGuard>;
  run: { maxTurns: number; advisor: string | null; ciDir: string; env: Record<string, string> };
}): Options {
  const { createSdkMcpServer, tool } = sdk;
  const wrap = async (r: Result | Promise<Result>): Promise<CallToolResult> => {
    const { text, isError } = await r;
    return { content: [{ type: 'text', text }], isError: isError === true };
  };
  const review = createSdkMcpServer({
    name: 'review',
    alwaysLoad: true,
    tools: [
      tool(
        'diff',
        "The PR's diff, whole or for the files named (both paths of a rename). A long diff comes in numbered parts: ask for each with part.",
        { paths: z.array(z.string()).optional(), part: z.number().int().optional() },
        async (a) => wrap(tools.diff(ctx, a)),
      ),
      tool('diff_list', 'Each file the PR changes, with how (`git diff --name-status`).', {}, async () =>
        wrap(tools.listing(ctx, '--name-status')),
      ),
      tool('diff_stat', 'How much each file changed (`git diff --stat`).', {}, async () =>
        wrap(tools.listing(ctx, '--stat')),
      ),
      tool(
        'show',
        'A file as HEAD (the PR) or the base branch holds it.',
        { ref: z.string(), path: z.string() },
        async (a) => wrap(tools.show(ctx, a)),
      ),
      tool('log', "The PR's commits, oldest first: short hash, author, subject.", {}, async () => wrap(tools.log(ctx))),
      tool('commit', 'One of the PR commits, with the files it touched.', { sha: z.string() }, async (a) =>
        wrap(tools.commit(ctx, a)),
      ),
      tool('pr', "The PR's title, description, review comments and this review's earlier summary.", {}, async () =>
        wrap(tools.pr(ctx)),
      ),
      tool(
        'post_summary',
        "Creates or replaces this review's summary comment on the PR.",
        { body: z.string() },
        async (a) => wrap(tools.postSummary(ctx, a)),
      ),
    ],
  });
  const comments = createSdkMcpServer({
    name: 'github_inline_comment',
    alwaysLoad: true,
    tools: [
      tool(
        'create_inline_comment',
        'Leaves an inline review comment on a line (or lines, with startLine) of a file the PR changes.',
        {
          path: z.string(),
          line: z.number(),
          startLine: z.number().optional(),
          side: z.enum(['RIGHT', 'LEFT']).optional(),
          body: z.string(),
        },
        async (a) => wrap(tools.inlineComment(ctx, a)),
      ),
    ],
  });
  const ownTools = [
    ...['diff', 'diff_list', 'diff_stat', 'show', 'log', 'commit', 'pr', 'post_summary'].map(
      (t) => `mcp__review__${t}`,
    ),
    'mcp__github_inline_comment__create_inline_comment',
  ];
  // The reviewer only reads and reports, and every call passes guard.ts first.
  return {
    model: 'sonnet',
    ...(run.advisor ? { settings: { advisorModel: run.advisor } } : {}),
    systemPrompt: readFileSync(path.join(HERE, 'system.md'), 'utf8'),
    // No Bash, Edit, Write or Agent.
    tools: BUILT_IN,
    allowedTools: [...BUILT_IN, ...ownTools],
    disallowedTools: DISALLOWED,
    // Never "auto", whose classifier could approve a call.
    permissionMode: 'default',
    // Loads the base's CLAUDE.md (action.yml restores it), and only our MCP servers.
    settingSources: ['project'],
    strictMcpConfig: true,
    mcpServers: { review, github_inline_comment: comments },
    maxTurns: run.maxTurns,
    cwd: ctx.repoDir,
    additionalDirectories: [run.ciDir],
    // An allowlist: the GitHub token stays in this process.
    env: run.env,
    hooks: {
      PreToolUse: [
        {
          hooks: [
            (input) => {
              const { tool_name, tool_input } = input as { tool_name: string; tool_input: unknown };
              const decision = guard.before(tool_name, tool_input);
              return Promise.resolve(
                decision.allow
                  ? { continue: true }
                  : {
                      hookSpecificOutput: {
                        hookEventName: 'PreToolUse' as const,
                        permissionDecision: 'deny' as const,
                        permissionDecisionReason: decision.reason,
                      },
                    },
              );
            },
          ],
        },
      ],
      PostToolUse: [
        {
          hooks: [
            (input) => {
              const { tool_name, tool_response } = input as {
                tool_name: string;
                tool_response: unknown;
              };
              guard.after(tool_name, tool_response);
              return Promise.resolve({ continue: true });
            },
          ],
        },
      ],
    },
  };
}

export type Attempt = {
  messages: unknown[];
  stopped: 'credit' | 'limit' | null;
  finished: boolean;
  /** whether it failed because its credential was refused (refusedSignIn) */
  refused: boolean;
  /** how many turns it ran (0 when it gave no count) */
  turns: number;
  report: string;
};

/**
 * Runs one attempt at the pass, signed in as `auth`, with its own config
 * folder and guard.
 */
async function attempt({
  sdk,
  ctx,
  env,
  as,
  run,
}: {
  sdk: typeof import('@anthropic-ai/claude-agent-sdk');
  ctx: Context;
  env: Record<string, string | undefined>;
  as: { auth: Auth; tokenFile: string | null; configDir: string; refresh?: () => Promise<void> };
  run: { prompt: string; maxTurns: number; advisor: string | null; ciDir: string };
}): Promise<Attempt> {
  mkdirSync(as.configDir, { recursive: true });
  // The SDK saves long tool output in its config folder, which the
  // reviewer reads back, so it's a guard root.
  const guard = createGuard({ roots: [ctx.repoDir, run.ciDir, as.configDir], cwd: ctx.repoDir });
  const options = queryOptions({
    sdk,
    ctx,
    guard,
    run: { ...run, env: reviewerEnv(env, as) },
  });
  const messages: unknown[] = [];
  let failure = '';
  try {
    for await (const message of sdk.query({ prompt: run.prompt, options })) {
      messages.push(message);
      await as.refresh?.();
    }
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
  }
  const result = lastResult(messages);
  return {
    messages,
    stopped: stoppedBy(messages, failure),
    finished: !failure && result?.subtype === 'success' && result.is_error !== true,
    refused: refusedSignIn(messages, failure),
    turns: Number.isSafeInteger(result?.num_turns) ? (result?.num_turns as number) : 0,
    report: failure ? `${report(result)}\n\nThe pass failed: ${failure}` : report(result),
  };
}

/** The API attempt's sign-in: the key, or else a fresh OIDC token for federation. */
async function apiSignIn({
  env,
  temp,
  fetchImpl,
}: {
  env: Record<string, string | undefined>;
  temp: string;
  fetchImpl: Awaited<ReturnType<typeof sdkRun>>['fetchImpl'];
}) {
  let tokenFile: string | null = null;
  let refresh: (() => Promise<void>) | undefined;
  // Fetched only when the API attempt runs.
  if (!env.ANTHROPIC_API_KEY) {
    // Fresh per attempt, as reuse gives `jti_reused`. It lasts 5 minutes, so identity.ts
    // rewrites the file (ci#360).
    tokenFile = path.join(temp, 'oidc-token');
    refresh = await signedIn(tokenFile, () => oidcToken(env, fetchImpl));
  }
  return { auth: 'api' as const, tokenFile, refresh };
}

type AttemptInput = Parameters<typeof attempt>[0];
type Outcome = Attempt;

/** The stopped or refused pass once more, on the API: the pass to report, and why the sign-in failed. */
async function retryOnApi({
  apiAs,
  sdk,
  ctx,
  env,
  run,
  temp,
  first,
}: {
  apiAs: () => ReturnType<typeof apiSignIn>;
  sdk: AttemptInput['sdk'];
  ctx: AttemptInput['ctx'];
  env: AttemptInput['env'];
  run: AttemptInput['run'];
  temp: string;
  first: Outcome;
}): Promise<{ last: Outcome; retryFailure: string }> {
  // A retry sign-in can fail after the first attempt posted: report
  // the stop, not a crash.
  let as: Awaited<ReturnType<typeof apiSignIn>>;
  try {
    as = await apiAs();
  } catch (error) {
    return { last: first, retryFailure: error instanceof Error ? error.message : String(error) };
  }
  // A fresh config folder and guard, so it can't read the stopped attempt's files. The note
  // says not to repeat comments.
  const last = await attempt({
    sdk,
    ctx,
    env,
    as: { ...as, configDir: path.join(temp, 'config-retry') },
    run: { ...run, prompt: `${run.prompt}\n${RETRY_NOTE}` },
  });
  return { last, retryFailure: '' };
}

/**
 * Runs one pass, on the subscription when its token is given, and retries
 * one the subscription stopped on the API. Returns the
 * outputs and whether it finished.
 */
export async function main(
  env: Record<string, string | undefined>,
  deps: {
    sdk?: typeof import('@anthropic-ai/claude-agent-sdk');
    fetchImpl?: Fetch;
    root?: string;
  } = {},
): Promise<{
  executionFile: string;
  limitFile: string;
  stopped: 'credit' | 'limit' | null;
  finished: boolean;
  fallback: boolean;
  /** whether the API refused the subscription token, which the owner must renew */
  refused: boolean;
  turns: number;
  report: string;
}> {
  const { fetchImpl, sdk, root, need } = await sdkRun(env, deps);
  const temp = path.join(need('RUNNER_TEMP'), 'claude-review-sdk');
  mkdirSync(temp, { recursive: true });

  const apiAs = () => apiSignIn({ env, temp, fetchImpl });

  const ctx = {
    repoDir: root,
    base: env.BASE_REF || 'main',
    repo: need('REPO'),
    pr: need('PR'),
    headSha: need('HEAD_SHA'),
    api: github(need('GH_TOKEN'), fetchImpl),
  };
  const run = {
    prompt: need('PROMPT'),
    maxTurns: Number(env.MAX_TURNS) || 200,
    advisor: env.ADVISOR || null,
    ciDir: need('CI_DIR'),
  };
  // Subscription first: the owner's choice, after auto-reload charged her card every day or two.
  // The API takes over only a stopped or refused pass.
  const subscription = Boolean(env.CLAUDE_CODE_OAUTH_TOKEN);
  const first = await attempt({
    sdk,
    ctx,
    env,
    as: {
      ...(subscription ? { auth: 'subscription', tokenFile: null } : await apiAs()),
      configDir: path.join(temp, 'config'),
    },
    run,
  });
  // A stop or refused token runs once more on the API (#57). A refused token sends passes there
  // until renewed (`claude setup-token`). Still stopped: warning, `stopped`, stopped.ts fails.
  const fallback = subscription && (first.stopped !== null || first.refused);
  const { last, retryFailure } = fallback
    ? await retryOnApi({ apiAs, sdk, ctx, env, run, temp, first })
    : { last: first, retryFailure: '' };
  const executionFile = env.OUT_FILE || path.join(temp, 'execution.json');
  writeFileSync(executionFile, JSON.stringify(last.messages));
  // The execution file holds only the last attempt. The stop's window and reset (when a re-run
  // can work) go beside it.
  let limitFile = '';
  if (fallback && first.stopped) {
    limitFile = executionFile.replace(/(\.json)?$/, '-subscription.json');
    writeFileSync(limitFile, JSON.stringify(first.messages));
  }
  const retried = retryFailure
    ? `the API retry couldn't sign in: ${retryFailure}`
    : `retried on the API:\n\n${last.report}`;
  return {
    executionFile,
    limitFile,
    stopped: last.stopped,
    finished: last.finished,
    fallback,
    // How far it got: a stopped first attempt may have read and posted
    // more than the retry.
    turns: Math.max(first.turns, last.turns),
    refused: subscription && first.refused,
    report: fallback
      ? `${first.report}\n\n${first.refused ? 'The Claude subscription token was refused' : `Stopped (${first.stopped}) on the Claude subscription`}; ${retried}`
      : last.report,
  };
}

if (isMain(import.meta.url)) {
  const {
    executionFile,
    limitFile,
    stopped,
    finished,
    fallback,
    refused,
    turns,
    report: text,
  } = await main(process.env);
  setOutput('execution_file', executionFile);
  setOutput('limit_file', limitFile);
  setOutput('stopped', stopped ?? '');
  setOutput('fallback', fallback ? 'true' : '');
  setOutput('turns', String(turns));
  summary(text);
  console.log(text);
  if (refused) {
    console.log(
      '::warning title=Claude subscription token refused::The API refused CLAUDE_CODE_OAUTH_TOKEN, so this review ran on API credit. Renew it with `claude setup-token` and update the secret.',
    );
  }
  if (stopped) {
    const why = stopped === 'credit' ? 'the API credit is spent' : 'a spend or usage limit was reached';
    const retry = fallback
      ? 'It stopped on the Claude subscription, and the retry on the API stopped too.'
      : 'No subscription token was given, so it ran on the API alone.';
    console.log(`::warning title=Claude Review stopped::Claude Review didn't finish: ${why}. ${retry}`);
  } else if (!finished) {
    process.exit(1);
  }
}
