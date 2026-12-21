import { mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { importOnly, runAsScript, stepOutputs } from '../lib/test-script.ts';
import { fakeFetch } from './fakeFetch.ts';
import { github, type Fetch } from './github.ts';
import {
  RETRY_NOTE,
  lastResult,
  main,
  oidcToken,
  refusedSignIn,
  report,
  reviewerEnv,
  stoppedBy,
} from './sdk.ts';
import { appGit, testApp } from './testApp.ts';
import * as tools from './tools.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OIDC = 'https://oidc.example/token?x=1';

/**
 * Anything the fake SDK was handed: options, servers, tools, hooks. Read loosely, as the tests poke
 * at its parts.
 */
type Loose = { [key: string]: Loose } & ((...args: unknown[]) => Promise<Loose>);

/**
 * A fake Agent SDK: records the options it's given and yields the messages,
 * or with `then`, those of `then` from its second query on; with `throws`,
 * it throws that after yielding them.
 */
function fakeSdk(messages: unknown[], behaviour: { throws?: string; then?: unknown[] } = {}) {
  const seen: { prompt?: string; options?: Loose; calls: { prompt: string; options: Loose }[] } = {
    calls: [],
  };
  const sdk = {
    createSdkMcpServer: (server: { name: string; tools: unknown[] }) => ({
      type: 'sdk',
      ...server,
    }),
    tool: (
      name: string,
      description: string,
      schema: unknown,
      handler: (args: unknown) => Promise<unknown>,
    ) => ({ name, description, schema, handler }),
    /**
     * @yields {unknown} each message
     */
    query: async function* ({ prompt, options }: { prompt: string; options: Loose }) {
      seen.prompt = prompt;
      seen.options = options;
      seen.calls.push({ prompt, options });
      yield* seen.calls.length > 1 && behaviour.then ? behaviour.then : messages;
      if (behaviour.throws) throw new Error(behaviour.throws);
    },
  };
  return {
    sdk: sdk as unknown as typeof import('@anthropic-ai/claude-agent-sdk'),
    seen,
  };
}

const success = {
  type: 'result',
  subtype: 'success',
  is_error: false,
  num_turns: 3,
  total_cost_usd: 0.046,
  result: 'done',
  modelUsage: {
    'claude-sonnet-5-5': {
      inputTokens: 6,
      outputTokens: 509,
      cacheReadInputTokens: 20384,
      cacheCreationInputTokens: 15465,
      costUSD: 0.0458,
    },
  },
};

function env(over: Record<string, string> = {}): Record<string, string> {
  return {
    RUNNER_TEMP: mkdtempSync(path.join(tmpdir(), 'review-sdk-')),
    PROMPT: 'Review it.',
    MAX_TURNS: '40',
    CI_DIR: '/ci',
    REPO: 'o/r',
    PR: '7',
    BASE_REF: 'main',
    HEAD_SHA: 'a'.repeat(40),
    GH_TOKEN: 'ghs_claude',
    GITHUB_TOKEN: 'ghs_job',
    PATH: '/usr/bin',
    HOME: '/home/runner',
    ANTHROPIC_FEDERATION_RULE_ID: 'fdrl_1',
    ANTHROPIC_ORGANIZATION_ID: 'org',
    ACTIONS_ID_TOKEN_REQUEST_URL: OIDC,
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'bearer',
    ...over,
  };
}

const oidc = fakeFetch({
  [`GET ${OIDC}&audience=${encodeURIComponent('https://api.anthropic.com')}`]: [
    200,
    { value: 'jwt-1' },
  ],
});

describe('main, on a pass that outlives its identity token', () => {
  it('writes a new identity token while the pass runs', async () => {
    const now = Math.floor(Date.now() / 1000);
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const old = `h.${part({ iat: now - 1000, exp: now - 700 })}.s`;
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      return { ok: true, status: 200, json: async () => ({ value: `${old}${calls}` }) };
    }) as unknown as Fetch;
    const { sdk, seen } = fakeSdk([{ type: 'assistant' }, success]);
    await main(env(), { sdk, fetchImpl, root: '/app' });
    expect(calls).toBe(3);
    const file = String((seen.options as Loose).env.ANTHROPIC_IDENTITY_TOKEN_FILE);
    expect(readFileSync(file, 'utf8')).toBe(`${old}3`);
  });
});

describe('main', () => {
  it('runs a pass locked down to reading and reporting, and writes its messages', async () => {
    const { sdk, seen } = fakeSdk([{ type: 'assistant' }, success]);
    const vars = env({ ADVISOR: 'opus' });
    const out = await main(vars, { sdk, fetchImpl: oidc, root: '/app' });
    expect(out).toMatchObject({ stopped: null, finished: true });
    expect(JSON.parse(readFileSync(out.executionFile, 'utf8'))).toEqual([
      { type: 'assistant' },
      success,
    ]);
    expect(out.report).toContain('success, 3 turns, $0.046');
    expect(out.report).toContain('| claude-sonnet-5-5 | $0.046 | 6 | 15465 | 20384 | 509 |');

    const o = seen.options as Loose;
    expect(seen.prompt).toBe('Review it.');
    expect(o).toMatchObject({
      model: 'sonnet',
      settings: { advisorModel: 'opus' },
      tools: ['Read', 'Grep', 'Glob', 'WebSearch', 'WebFetch'],
      disallowedTools: ['Bash', 'Edit', 'Write', 'NotebookEdit', 'Agent'],
      permissionMode: 'default',
      settingSources: ['project'],
      strictMcpConfig: true,
      maxTurns: 40,
      cwd: '/app',
      additionalDirectories: ['/ci'],
    });
    expect(o.allowedTools).toContain('mcp__review__diff');
    expect(o.allowedTools).not.toContain('Bash');
    expect(o.systemPrompt).toContain('You have no shell');
    expect(Object.keys(o.mcpServers)).toEqual(['review', 'github_inline_comment']);

    // Neither GitHub token reaches the reviewer's process.
    expect(o.env.GH_TOKEN).toBeUndefined();
    expect(o.env.GITHUB_TOKEN).toBeUndefined();
    expect(o.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN).toBeUndefined();
    expect(readFileSync(String(o.env.ANTHROPIC_IDENTITY_TOKEN_FILE), 'utf8')).toBe('jwt-1');
  });

  it('guards every tool call with its hooks', async () => {
    const { sdk, seen } = fakeSdk([success]);
    await main(env(), { sdk, fetchImpl: oidc, root: '/app' });
    const o = seen.options as Loose;
    const pre = o.hooks.PreToolUse[0].hooks[0];
    const post = o.hooks.PostToolUse[0].hooks[0];
    expect(await pre({ tool_name: 'Bash', tool_input: { command: 'ls' } })).toMatchObject({
      hookSpecificOutput: { permissionDecision: 'deny' },
    });
    expect(await pre({ tool_name: 'Read', tool_input: { file_path: '/app/a.ts' } })).toEqual({
      continue: true,
    });
    const url = 'https://docs.example.com/x';
    expect(await pre({ tool_name: 'WebFetch', tool_input: { url } })).toMatchObject({
      hookSpecificOutput: { permissionDecision: 'deny' },
    });
    expect(await post({ tool_name: 'WebSearch', tool_response: `found ${url}` })).toEqual({
      continue: true,
    });
    expect(await pre({ tool_name: 'WebFetch', tool_input: { url } })).toEqual({ continue: true });
  });

  it("wraps each tool's result for the SDK, an error flagged", async () => {
    const { sdk, seen } = fakeSdk([success]);
    await main(env(), { sdk, fetchImpl: oidc, root: '/app' });
    const servers = (seen.options as Loose).mcpServers;
    const list = servers.review.tools as unknown as { name: string; handler: Loose }[];
    const show = list.find((t) => t.name === 'show') as { handler: Loose };
    expect(await show.handler({ ref: 'HEAD~2', path: 'a.ts' })).toEqual({
      content: [{ type: 'text', text: 'ref must be HEAD or origin/main' }],
      isError: true,
    });
    expect(list.map((t) => t.name)).toEqual([
      'diff',
      'diff_list',
      'diff_stat',
      'show',
      'log',
      'commit',
      'pr',
      'post_summary',
    ]);
    expect(servers.github_inline_comment.tools[0].name).toBe('create_inline_comment');
  });

  it('hands each tool its arguments, and each server loads up front', async () => {
    // A PR's checkout: origin/dev is its base, and HEAD one commit on.
    const root = testApp({ 'a.ts': 'one\n' });
    const git = (...args: string[]) => appGit(root, ...args).trim();
    git('update-ref', 'refs/remotes/origin/dev', 'HEAD');
    writeFileSync(path.join(root, 'a.ts'), 'two\n');
    git('commit', '-q', '--no-gpg-sign', '-am', 'change a');
    const headSha = git('rev-parse', 'HEAD');
    const routes: Record<string, [number, unknown]> = {
      'GET https://api.github.com/repos/o/r/pulls/7': [200, { title: 'T', body: 'B' }],
      'GET https://api.github.com/repos/o/r/pulls/7/comments?per_page=100': [200, []],
      'GET https://api.github.com/repos/o/r/issues/7/comments?per_page=100': [200, []],
    };
    const fetchImpl: Fetch = (url, init) =>
      url.startsWith(OIDC) ? oidc(url, init) : fakeFetch(routes)(url, init);
    const { sdk, seen } = fakeSdk([success]);
    await main(env({ BASE_REF: 'dev', HEAD_SHA: headSha }), { sdk, fetchImpl, root });
    const ctx = {
      repoDir: root,
      base: 'dev',
      repo: 'o/r',
      pr: '7',
      headSha,
      api: github('ghs_claude', fetchImpl),
    };
    const servers = (seen.options as Loose).mcpServers;
    expect(servers.review.alwaysLoad).toBe(true);
    expect(servers.github_inline_comment.alwaysLoad).toBe(true);
    type Tool = { name: string; schema: Record<string, unknown>; handler: Loose };
    const all = [
      ...(servers.review.tools as unknown as Tool[]),
      ...(servers.github_inline_comment.tools as unknown as Tool[]),
    ];
    const byName = Object.fromEntries(all.map((t) => [t.name, t]));
    const wrapped = async (r: tools.Result | Promise<tools.Result>) => {
      const { text, isError } = await r;
      return { content: [{ type: 'text', text }], isError: isError === true };
    };
    const cases: [string, Record<string, unknown>, Promise<unknown>, string[]][] = [
      [
        'diff',
        { paths: ['a.ts'] },
        wrapped(tools.diff(ctx, { paths: ['a.ts'] })),
        ['paths', 'part'],
      ],
      ['diff_list', {}, wrapped(tools.listing(ctx, '--name-status')), []],
      ['diff_stat', {}, wrapped(tools.listing(ctx, '--stat')), []],
      [
        'show',
        { ref: 'origin/dev', path: 'a.ts' },
        wrapped(tools.show(ctx, { ref: 'origin/dev', path: 'a.ts' })),
        ['ref', 'path'],
      ],
      ['log', {}, wrapped(tools.log(ctx)), []],
      ['commit', { sha: headSha }, wrapped(tools.commit(ctx, { sha: headSha })), ['sha']],
      ['pr', {}, wrapped(tools.pr(ctx)), []],
      ['post_summary', { body: ' ' }, wrapped(tools.postSummary(ctx, { body: ' ' })), ['body']],
      [
        'create_inline_comment',
        { path: 'nope.ts', line: 1, body: 'x' },
        wrapped(tools.inlineComment(ctx, { path: 'nope.ts', line: 1, body: 'x' })),
        ['path', 'line', 'startLine', 'side', 'body'],
      ],
    ];
    for (const [name, args, expected, keys] of cases) {
      expect(await byName[name].handler(args), name).toEqual(await expected);
      expect(Object.keys(byName[name].schema), name).toEqual(keys);
    }
    // A tool that answered is no error; the base is BASE_REF's.
    expect(await byName.show.handler({ ref: 'origin/dev', path: 'a.ts' })).toEqual({
      content: [{ type: 'text', text: 'one\n' }],
      isError: false,
    });
    const side = byName.create_inline_comment.schema.side as { safeParse: (v: unknown) => Loose };
    expect(['RIGHT', 'LEFT', undefined].map((v) => side.safeParse(v).success)).toEqual([
      true,
      true,
      true,
    ]);
    expect(side.safeParse('UP').success).toBe(false);
  });

  it('reads the base as main without BASE_REF', async () => {
    const { sdk, seen } = fakeSdk([success]);
    await main(env({ BASE_REF: '' }), { sdk, fetchImpl: oidc, root: '/app' });
    const list = (seen.options as Loose).mcpServers.review.tools as unknown as {
      name: string;
      handler: Loose;
    }[];
    const show = list.find((t) => t.name === 'show') as { handler: Loose };
    expect(await show.handler({ ref: 'HEAD~2', path: 'a.ts' })).toMatchObject({
      content: [{ text: 'ref must be HEAD or origin/main' }],
    });
  });

  it('writes the OIDC token for the owner alone', async () => {
    const { sdk, seen } = fakeSdk([success]);
    await main(env(), { sdk, fetchImpl: oidc, root: '/app' });
    const file = String((seen.options as Loose).env.ANTHROPIC_IDENTITY_TOKEN_FILE);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it('stops on spent credit, saying so, rather than failing', async () => {
    const credit = { ...success, is_error: true, result: 'API Error: Credit balance is too low' };
    const { sdk } = fakeSdk([credit]);
    expect(await main(env(), { sdk, fetchImpl: oidc, root: '/app' })).toMatchObject({
      stopped: 'credit',
      finished: false,
    });
  });

  it('runs on the subscription first, with only that credential and no OIDC token', async () => {
    const { sdk, seen } = fakeSdk([success]);
    const vars = env({ CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat-1' });
    const out = await main(vars, { sdk, fetchImpl: fakeFetch({}), root: '/app' });
    expect(out).toMatchObject({ stopped: null, finished: true, fallback: false });
    expect(seen.calls).toHaveLength(1);
    const o = seen.calls[0].options;
    expect(o.env).toMatchObject({ CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat-1' });
    for (const name of [
      'ANTHROPIC_API_KEY',
      'ANTHROPIC_FEDERATION_RULE_ID',
      'ANTHROPIC_ORGANIZATION_ID',
      'ANTHROPIC_IDENTITY_TOKEN_FILE',
    ]) {
      expect(o.env[name]).toBeUndefined();
    }
    expect(seen.calls[0].prompt).toBe('Review it.');
  });

  it('retries a pass the subscription stopped once on the API, with only that credential', async () => {
    const usage = { ...success, is_error: true, api_error: 'usage_limit_reached', result: 'x' };
    const { sdk, seen } = fakeSdk([{ type: 'assistant', n: 1 }, usage], {
      then: [{ type: 'assistant', n: 2 }, success],
    });
    const vars = env({ CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat-1' });
    const out = await main(vars, { sdk, fetchImpl: oidc, root: '/app' });
    expect(out).toMatchObject({ stopped: null, finished: true, fallback: true });
    expect(out.report).toContain('on the Claude subscription; retried on the API');
    // The execution file holds the retry's messages only.
    expect(JSON.parse(readFileSync(out.executionFile, 'utf8'))).toEqual([
      { type: 'assistant', n: 2 },
      success,
    ]);
    // The subscription's stop, for stopped.ts to name its limit and reset.
    expect(JSON.parse(readFileSync(out.limitFile, 'utf8'))).toEqual([
      { type: 'assistant', n: 1 },
      usage,
    ]);

    expect(seen.calls).toHaveLength(2);
    const [first, retry] = seen.calls;
    expect(first.options.env.CLAUDE_CODE_OAUTH_TOKEN).toBe('sk-ant-oat-1');
    expect(first.options.env.ANTHROPIC_IDENTITY_TOKEN_FILE).toBeUndefined();
    expect(retry.options.env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
    expect(retry.options.env.ANTHROPIC_FEDERATION_RULE_ID).toBeDefined();
    expect(readFileSync(String(retry.options.env.ANTHROPIC_IDENTITY_TOKEN_FILE), 'utf8')).toBe(
      'jwt-1',
    );
    // A fresh config folder, which its guard's roots name instead of the first's.
    expect(retry.options.env.CLAUDE_CONFIG_DIR).not.toBe(first.options.env.CLAUDE_CONFIG_DIR);
    const read = retry.options.hooks.PreToolUse[0].hooks[0];
    const firstFile = path.join(String(first.options.env.CLAUDE_CONFIG_DIR), 'session.jsonl');
    expect(await read({ tool_name: 'Read', tool_input: { file_path: firstFile } })).toMatchObject({
      hookSpecificOutput: { permissionDecision: 'deny' },
    });
    expect(retry.prompt).toBe(`Review it.\n${RETRY_NOTE}`);
    expect(first.prompt).toBe('Review it.');

    // Nothing sdk.ts itself wrote holds the token. What the real CLI writes
    // under its config folder isn't covered: the fake SDK runs no CLI.
    for (const file of readdirSync(vars.RUNNER_TEMP, { recursive: true, withFileTypes: true })) {
      if (file.isFile()) {
        const text = readFileSync(path.join(file.parentPath, file.name), 'utf8');
        expect(text).not.toContain('sk-ant-oat-1');
      }
    }
  });

  it("reports a subscription stop whose API retry couldn't sign in, rather than crashing", async () => {
    const usage = { ...success, is_error: true, api_error: 'usage_limit_reached', result: 'x' };
    const { sdk, seen } = fakeSdk([usage]);
    const vars = env({ CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat-1', ACTIONS_ID_TOKEN_REQUEST_URL: '' });
    const out = await main(vars, { sdk, fetchImpl: fakeFetch({}), root: '/app' });
    expect(seen.calls).toHaveLength(1);
    expect(out).toMatchObject({ stopped: 'limit', finished: false, fallback: true });
    expect(out.report).toContain("the API retry couldn't sign in: no GitHub OIDC token");
    expect(JSON.parse(readFileSync(out.limitFile, 'utf8'))).toEqual([usage]);
  });

  it('retries on the API key, never shown to the subscription attempt, with no OIDC token', async () => {
    const usage = { ...success, is_error: true, api_error: 'usage_limit_reached', result: 'x' };
    const { sdk, seen } = fakeSdk([usage], { then: [success] });
    const vars = env({
      CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat-1',
      ANTHROPIC_API_KEY: 'sk-test',
      ACTIONS_ID_TOKEN_REQUEST_URL: '',
    });
    const out = await main(vars, { sdk, fetchImpl: fakeFetch({}), root: '/app' });
    expect(out).toMatchObject({ stopped: null, finished: true, fallback: true });
    const [first, retry] = seen.calls;
    expect(first.options.env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(retry.options.env.ANTHROPIC_API_KEY).toBe('sk-test');
    expect(retry.options.env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
    expect(retry.options.env.ANTHROPIC_IDENTITY_TOKEN_FILE).toBeUndefined();
  });

  it('runs a pass whose subscription token was refused on the API, warning to renew it', async () => {
    const refused = {
      ...success,
      is_error: true,
      num_turns: 1,
      result: 'Failed to authenticate. API Error: 401 OAuth access token is invalid',
    };
    const { sdk, seen } = fakeSdk([refused], { then: [success] });
    const vars = env({ CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat-old' });
    const out = await main(vars, { sdk, fetchImpl: oidc, root: '/app' });
    expect(out).toMatchObject({
      stopped: null,
      finished: true,
      fallback: true,
      refused: true,
      limitFile: '',
    });
    expect(out.report).toContain('The Claude subscription token was refused; retried on the API');
    expect(seen.calls).toHaveLength(2);
    expect(seen.calls[1].options.env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
    expect(seen.calls[1].options.env.ANTHROPIC_IDENTITY_TOKEN_FILE).toBeDefined();
  });

  it('retries at most once, and not at all without a token or a stop', async () => {
    const limit = { ...success, is_error: true, result: 'You have reached your spend limit' };
    const twice = fakeSdk([{ ...limit, num_turns: 40 }], { then: [{ ...limit, num_turns: 1 }] });
    const vars = env({ CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat-1' });
    expect(await main(vars, { sdk: twice.sdk, fetchImpl: oidc, root: '/app' })).toMatchObject({
      stopped: 'limit',
      finished: false,
      fallback: true,
      // How far the pass got: the first attempt's 40 turns, not the retry's one.
      turns: 40,
    });
    expect(twice.seen.calls).toHaveLength(2);

    const none = fakeSdk([limit]);
    expect(await main(env(), { sdk: none.sdk, fetchImpl: oidc, root: '/app' })).toMatchObject({
      stopped: 'limit',
      fallback: false,
    });
    expect(none.seen.calls).toHaveLength(1);

    const capped = { ...success, subtype: 'error_max_turns', is_error: true, result: undefined };
    const other = fakeSdk([capped]);
    await main(vars, { sdk: other.sdk, fetchImpl: oidc, root: '/app' });
    expect(other.seen.calls).toHaveLength(1);
  });

  it("fails a pass that didn't finish, or threw, keeping what it got", async () => {
    const capped = { ...success, subtype: 'error_max_turns', is_error: true, result: undefined };
    expect(
      await main(env(), { sdk: fakeSdk([capped]).sdk, fetchImpl: oidc, root: '/app' }),
    ).toMatchObject({
      stopped: null,
      finished: false,
    });
    const threw = await main(env(), {
      sdk: fakeSdk([], { throws: 'Claude Code process exited' }).sdk,
      fetchImpl: oidc,
      root: '/app',
    });
    expect(threw).toMatchObject({ stopped: null, finished: false });
    expect(threw.report).toContain('The pass failed: Claude Code process exited');
    expect(JSON.parse(readFileSync(threw.executionFile, 'utf8'))).toEqual([]);
    // A success result doesn't make up for the query throwing after it.
    const after = fakeSdk([success], { throws: 'Claude Code process exited' });
    expect(await main(env(), { sdk: after.sdk, fetchImpl: oidc, root: '/app' })).toMatchObject({
      finished: false,
    });
    // Nor does a result that isn't one of success, or no result at all.
    for (const messages of [[{ ...capped, is_error: false }], []]) {
      const { sdk } = fakeSdk(messages);
      expect(await main(env(), { sdk, fetchImpl: oidc, root: '/app' })).toMatchObject({
        stopped: null,
        finished: false,
      });
    }
  });

  it('signs in with an API key instead, with no OIDC token', async () => {
    const { sdk, seen } = fakeSdk([success]);
    await main(env({ ANTHROPIC_API_KEY: 'sk-test', ACTIONS_ID_TOKEN_REQUEST_URL: '' }), {
      sdk,
      fetchImpl: fakeFetch({}),
      root: '/app',
    });
    const o = seen.options as Loose;
    expect(o.env.ANTHROPIC_API_KEY).toBe('sk-test');
    expect(o.env.ANTHROPIC_IDENTITY_TOKEN_FILE).toBeUndefined();
    // The key alone: the federation IDs beside it would be a second credential.
    expect(o.env.ANTHROPIC_FEDERATION_RULE_ID).toBeUndefined();
    expect(o.settings).toBeUndefined();
  });

  it('needs its inputs', async () => {
    await expect(
      main(env({ REPO: '' }), { sdk: fakeSdk([]).sdk, fetchImpl: oidc }),
    ).rejects.toThrow('REPO is not set');
  });
});

describe('refusedSignIn', () => {
  it("reads a refused credential from the API's error, never the reviewer's words", () => {
    const failed = (result: string) => [{ ...success, is_error: true, result }];
    expect(
      refusedSignIn(
        failed('Failed to authenticate. API Error: 401 OAuth access token is invalid'),
        '',
      ),
    ).toBe(true);
    expect(refusedSignIn([{ type: 'assistant', error: 'authentication_failed' }], 'exited')).toBe(
      true,
    );
    expect(refusedSignIn([], 'API Error: 401 {"type":"authentication_error"}')).toBe(true);
    // A pass that finished, whatever it says, or failed for another reason.
    expect(refusedSignIn([{ ...success, result: 'This PR handles a 401.' }], '')).toBe(false);
    expect(refusedSignIn(failed('Credit balance is too low'), '')).toBe(false);
    expect(refusedSignIn([], '')).toBe(false);
  });
});

describe('refusedSignIn, which messages count', () => {
  const failed = (extra: Record<string, unknown>) => ({ ...success, is_error: true, ...extra });
  it('reads the errors list of a failed result', () => {
    expect(refusedSignIn([failed({ result: 'x', errors: ['Failed to authenticate'] })], '')).toBe(
      true,
    );
    expect(refusedSignIn([failed({ result: 'x', errors: 'Failed to authenticate' })], '')).toBe(
      false,
    );
  });
  it('reads a result text only from a failed result, and only a string', () => {
    expect(refusedSignIn([failed({ result: 'API Error: 401' })], '')).toBe(true);
    expect(refusedSignIn([failed({ result: { a: '401' } })], '')).toBe(false);
    // The query threw for another reason, and the pass finished: the reviewer's words don't count.
    expect(refusedSignIn([{ ...success, result: 'API Error: 401' }], 'boom')).toBe(false);
  });
  it('reads an assistant message by its own error only', () => {
    const stray = { type: 'assistant', error: 'authentication_failed' };
    // A finished pass is never a refused sign-in, whatever a message in it says.
    expect(refusedSignIn([stray, success], '')).toBe(false);
    expect(refusedSignIn([{ type: 'user', error: 'authentication_failed' }], 'boom')).toBe(false);
    expect(refusedSignIn([{ type: 'assistant', error: 5 }], 'boom')).toBe(false);
    expect(refusedSignIn([{ type: 'assistant', error: 'rate_limit' }], 'boom')).toBe(false);
    expect(
      refusedSignIn([{ type: 'assistant', error: 'rate_limit', note: 'HTTP 401' }], 'boom'),
    ).toBe(true);
    expect(refusedSignIn([{ type: 'user', error: 'x', note: 'HTTP 401' }], 'boom')).toBe(false);
    expect(refusedSignIn([null, 5, 'x'], 'boom')).toBe(false);
  });
});

describe('main, the file that keeps the subscription limit', () => {
  it('is named after the execution file, whether or not it ends in .json', async () => {
    const usage = { ...success, is_error: true, api_error: 'usage_limit_reached', result: 'x' };
    for (const name of ['exec.json', 'exec']) {
      const { sdk } = fakeSdk([usage], { then: [success] });
      const out = path.join(mkdtempSync(path.join(tmpdir(), 'sdk-limit-')), name);
      const vars = env({ CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat-1', OUT_FILE: out });
      const got = await main(vars, { sdk, fetchImpl: oidc, root: '/app' });
      expect(got.executionFile).toBe(out);
      expect(got.limitFile).toBe(`${out.replace(/\.json$/, '')}-subscription.json`);
    }
  });
});

describe('main, a refused credential', () => {
  const denied = [
    { type: 'assistant', error: 'authentication_failed' },
    { ...success, is_error: true, result: 'Failed to authenticate. API Error: 401' },
  ];
  it('is a refused subscription token only when the pass ran on the subscription', async () => {
    const api = await main(env(), { sdk: fakeSdk(denied).sdk, fetchImpl: oidc, root: '/app' });
    expect(api.refused).toBe(false);
    const sub = await main(env({ CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat-1' }), {
      sdk: fakeSdk(denied, { then: [success] }).sdk,
      fetchImpl: oidc,
      root: '/app',
    });
    expect(sub.refused).toBe(true);
    expect(sub.fallback).toBe(true);
  });
});

describe('oidcToken', () => {
  it('needs id-token: write, and a token back', async () => {
    await expect(oidcToken({}, oidc)).rejects.toThrow('id-token: write');
    await expect(oidcToken({ ACTIONS_ID_TOKEN_REQUEST_URL: OIDC }, oidc)).rejects.toThrow(
      'id-token: write',
    );
    await expect(oidcToken({ ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'b' }, oidc)).rejects.toThrow(
      'id-token: write',
    );
    const vars = { ACTIONS_ID_TOKEN_REQUEST_URL: OIDC, ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'b' };
    await expect(oidcToken(vars, fakeFetch({}))).rejects.toThrow('failed: 404');
    for (const value of [undefined, '', 5]) {
      const bad = fakeFetch({
        [`GET ${OIDC}&audience=${encodeURIComponent('https://api.anthropic.com')}`]: [
          200,
          { value },
        ],
      });
      await expect(oidcToken(vars, bad)).rejects.toThrow('GitHub gave no OIDC token');
    }
  });

  it('asks with the job its bearer token', async () => {
    const calls: { url: string; headers?: Record<string, string> }[] = [];
    const recorded = fakeFetch(
      {
        [`GET ${OIDC}&audience=${encodeURIComponent('https://api.anthropic.com')}`]: [
          200,
          { value: 'jwt' },
        ],
      },
      calls,
    );
    const vars = { ACTIONS_ID_TOKEN_REQUEST_URL: OIDC, ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'b3' };
    expect(await oidcToken(vars, recorded)).toBe('jwt');
    expect(calls.map((c) => c.headers)).toEqual([{ authorization: 'Bearer b3' }]);
  });
});

describe('helpers', () => {
  it('tells spent credit and limits from other failures, by the API only', () => {
    const failed = (result: string) => [{ ...success, is_error: true, result }];
    expect(stoppedBy(failed('API Error: Credit balance is too low'), '')).toBe('credit');
    expect(stoppedBy([{ type: 'assistant', error: 'billing_error' }, success], 'x')).toBe('credit');
    expect(stoppedBy(failed('You have reached your workspace spend limit'), '')).toBe('limit');
    expect(stoppedBy([], 'Credit balance is too low')).toBe('credit');
    // A transient rate limit is a failure to re-run, not a stop.
    expect(stoppedBy(failed('{"type":"rate_limit_error"}'), '')).toBeNull();
    expect(stoppedBy(failed('error_max_turns'), '')).toBeNull();
    // A pass with no result and nothing thrown didn't fail.
    expect(stoppedBy([], '')).toBeNull();
  });
  it("reads the result's errors, and only an error message's text", () => {
    const failed = (more: Record<string, unknown>) => ({ ...success, is_error: true, ...more });
    expect(stoppedBy([failed({ result: 'x', errors: ['Credit balance is too low'] })], '')).toBe(
      'credit',
    );
    // The result's text counts only as a string.
    expect(stoppedBy([failed({ result: ['Credit balance is too low'] })], '')).toBeNull();
    expect(stoppedBy([failed({ result: 'x', api_error: 'usage_limit_reached' })], '')).toBe(
      'limit',
    );
    const x = failed({ result: 'x' });
    // An assistant message counts only when it carries the API's error.
    expect(stoppedBy([{ type: 'user', error: 'billing_error' }, x], '')).toBeNull();
    expect(stoppedBy([{ type: 'assistant', api_error: 'usage_limit_reached' }, x], '')).toBeNull();
    expect(stoppedBy([{ type: 'assistant', error: 'rate_limit' }, x], '')).toBeNull();
    const credit = {
      type: 'assistant',
      error: 'invalid_request',
      text: 'Credit balance is too low',
    };
    expect(stoppedBy([credit, x], '')).toBe('credit');
  });
  it("stops on a subscription's usage limit, read from the API's error code", () => {
    const limited: Record<string, unknown>[] = JSON.parse(
      readFileSync(path.join(HERE, 'fixtures', 'usage-limit.json'), 'utf8'),
    );
    expect(stoppedBy(limited, '')).toBe('limit');
    // The weekly window, with only the assistant message carrying the code.
    const weekly = limited.map((m) =>
      m.type === 'result'
        ? { ...m, api_error: undefined, result: "You've hit your weekly limit" }
        : m.type === 'assistant'
          ? {
              ...m,
              api_error_params: {
                rate_limit_info: { status: 'rejected', rateLimitType: 'seven_day' },
              },
            }
          : m,
    );
    expect(stoppedBy(weekly, '')).toBe('limit');
    // The code on a pass that finished, or with no error, is no stop.
    const finished = limited.map((m) => (m.type === 'result' ? { ...m, is_error: false } : m));
    expect(stoppedBy(finished, '')).toBeNull();
    expect(
      stoppedBy([{ ...success, is_error: true, result: 'x', api_error: 'overloaded' }], ''),
    ).toBeNull();
  });
  it("never stops on the reviewer's own words in a pass that finished", () => {
    const words = {
      ...success,
      result: 'This PR handles the spend limit and credit balance is too low errors.',
    };
    expect(stoppedBy([words], '')).toBeNull();
    expect(
      stoppedBy([{ type: 'assistant', message: { content: 'spend limit' } }, success], ''),
    ).toBeNull();
  });
  it('finds the last result, and reports a pass without one', () => {
    expect(lastResult([{ type: 'result', n: 1 }, null, { type: 'result', n: 2 }])).toEqual({
      type: 'result',
      n: 2,
    });
    expect(lastResult([])).toBeUndefined();
    // What comes after the last result isn't one.
    expect(lastResult([{ type: 'result', n: 1 }, { type: 'assistant' }])).toEqual({
      type: 'result',
      n: 1,
    });
    expect(report(undefined)).toContain('no result');
    expect(report({ subtype: 'success', num_turns: 1 })).toContain('unknown');
    // A model's figures that aren't numbers show as blanks.
    const partial = { subtype: 'success', num_turns: 1, modelUsage: { m: { inputTokens: 2 } } };
    expect(report(partial).split('\n').at(-1)).toBe('| m |  | 2 |  |  |  |');
  });
  it('gives the reviewer only the allowed environment, with one credential', () => {
    const all = {
      PATH: '/bin',
      GH_TOKEN: 'x',
      GITHUB_TOKEN: 'y',
      AWS_SECRET: 'z',
      ANTHROPIC_AUTH_TOKEN: 'a',
      ANTHROPIC_FEDERATION_RULE_ID: 'fdrl',
      CLAUDE_CODE_OAUTH_TOKEN: 'oat',
    };
    const files = { tokenFile: '/t', configDir: '/c' };
    const app = { CLAUDE_CONFIG_DIR: '/c', CLAUDE_AGENT_SDK_CLIENT_APP: 'jbhirsh-ci-review' };
    expect(reviewerEnv({ ...all, ANTHROPIC_API_KEY: '' }, { auth: 'api', ...files })).toEqual({
      PATH: '/bin',
      ANTHROPIC_FEDERATION_RULE_ID: 'fdrl',
      ANTHROPIC_IDENTITY_TOKEN_FILE: '/t',
      ...app,
    });
    expect(reviewerEnv({ ...all, ANTHROPIC_API_KEY: 'sk' }, { auth: 'api', ...files })).toEqual({
      PATH: '/bin',
      ANTHROPIC_API_KEY: 'sk',
      ...app,
    });
    expect(
      reviewerEnv({ ...all, ANTHROPIC_API_KEY: 'sk' }, { auth: 'subscription', ...files }),
    ).toEqual({ PATH: '/bin', CLAUDE_CODE_OAUTH_TOKEN: 'oat', ...app });
    // An empty variable is left out, and with no token file there is none to name.
    const bare = reviewerEnv(
      { PATH: '/bin', HOME: '' },
      { ...files, auth: 'api', tokenFile: null },
    );
    expect(bare).toStrictEqual({ PATH: '/bin', ...app });
  });
});

describe('the command line', () => {
  // Run in process, so Stryker sees its lines run (lib/test-script.ts), with
  // a fake SDK in place of the real one.
  const script = path.join(HERE, 'sdk.ts');
  let answers: unknown[][] = [];
  afterEach(() => {
    vi.doUnmock('@anthropic-ai/claude-agent-sdk');
    vi.restoreAllMocks();
  });
  const run = async (attempts: unknown[][], over: Record<string, string> = {}) => {
    answers = [...attempts];
    vi.doMock('@anthropic-ai/claude-agent-sdk', () => ({
      ...fakeSdk([]).sdk,
      query: async function* () {
        yield* answers.shift() ?? [];
      },
    }));
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    // Vitest refuses a real exit; this records it instead.
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    const out = stepOutputs();
    const dir = mkdtempSync(path.join(tmpdir(), 'review-sdk-cli-'));
    const summaryFile = path.join(dir, 'summary.md');
    writeFileSync(summaryFile, '');
    const vars = {
      ...env({ ANTHROPIC_API_KEY: 'sk-test', ...over }),
      PATH: process.env.PATH ?? '',
      APP_ROOT: '/app',
      OUT_FILE: path.join(dir, 'execution.json'),
      GITHUB_OUTPUT: out.file,
      GITHUB_STEP_SUMMARY: summaryFile,
    };
    const code = await runAsScript(script, [], vars);
    return {
      code,
      outputs: out.read(),
      summary: readFileSync(summaryFile, 'utf8'),
      logs: log.mock.calls.map((c) => String(c[0])),
      exits: exit.mock.calls,
      executionFile: vars.OUT_FILE,
    };
  };
  const limit = { ...success, is_error: true, result: 'You have reached your spend limit' };
  const credit = { ...success, is_error: true, result: 'API Error: Credit balance is too low' };

  it('writes the outputs and the report of a pass that finished', async () => {
    const r = await run([[success]]);
    expect(r.code).toBe(0);
    expect(r.outputs).toEqual({
      execution_file: r.executionFile,
      limit_file: '',
      stopped: '',
      fallback: '',
      turns: '3',
    });
    expect(r.summary).toBe(`${report(success)}\n`);
    expect(r.logs).toEqual([report(success)]);
    expect(r.exits).toEqual([]);
  });

  it('warns to renew a subscription token the API refused', async () => {
    const refused = {
      ...success,
      is_error: true,
      result: 'Failed to authenticate. API Error: 401',
    };
    const r = await run([[refused], [success]], { CLAUDE_CODE_OAUTH_TOKEN: 'oat' });
    expect(
      r.logs.some((l) => l.startsWith('::warning title=Claude subscription token refused::')),
    ).toBe(true);
  });

  it('exits 1 for a pass that failed', async () => {
    const capped = { ...success, subtype: 'error_max_turns', is_error: true, result: 'x' };
    const r = await run([[capped]]);
    expect(r.outputs.stopped).toBe('');
    expect(r.logs).toEqual([report(capped)]);
    expect(r.exits).toEqual([[1]]);
  });

  it('warns, without failing, on a stop it could not retry', async () => {
    const r = await run([[credit]]);
    expect(r.outputs).toMatchObject({ stopped: 'credit', fallback: '' });
    expect(r.logs.at(-1)).toBe(
      "::warning title=Claude Review stopped::Claude Review didn't finish: the API credit is spent. No subscription token was given, so it ran on the API alone.",
    );
    expect(r.exits).toEqual([]);
  });

  it('warns on a limit the API retry stopped at too', async () => {
    const r = await run([[limit], [limit]], { CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat-1' });
    expect(r.outputs).toMatchObject({ stopped: 'limit', fallback: 'true' });
    expect(r.outputs.limit_file).toMatch(/-subscription\.json$/);
    expect(r.logs.at(-1)).toBe(
      "::warning title=Claude Review stopped::Claude Review didn't finish: a spend or usage limit was reached. It stopped on the Claude subscription, and the retry on the API stopped too.",
    );
    expect(r.exits).toEqual([]);
  });

  it('runs no command line when imported', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(await importOnly(script)).toBe(undefined);
    expect(log).not.toHaveBeenCalled();
  });
});
