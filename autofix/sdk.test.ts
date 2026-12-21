import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { importOnly, runAsScript, stepOutputs } from '../lib/test-script.ts';
import { fakeFetch } from '../review/fakeFetch.ts';
import { ALLOWED, TOOLS, allowedCommand, fixerEnv, main } from './sdk.ts';

const OIDC = 'https://oidc.example/token?x=1';
const oidc = fakeFetch({
  [`GET ${OIDC}&audience=${encodeURIComponent('https://api.anthropic.com')}`]: [
    200,
    { value: 'jwt' },
  ],
});

/** Anything the fake SDK was handed, read loosely. */
type Loose = { [key: string]: Loose } & ((...args: unknown[]) => Promise<Loose>);

function fakeSdk(messages: unknown[], behaviour: { throws?: string } = {}) {
  const seen: { options?: Loose; prompt?: string } = {};
  const sdk = {
    /**
     * @yields {unknown} each message
     */
    query: async function* ({ prompt, options }: { prompt: string; options: Loose }) {
      seen.prompt = prompt;
      seen.options = options;
      yield* messages;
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
  num_turns: 9,
  total_cost_usd: 0.2,
};

const env = (over: Record<string, string> = {}) => ({
  RUNNER_TEMP: mkdtempSync(path.join(tmpdir(), 'autofix-sdk-')),
  PROMPT: 'Fix CI.',
  GH_TOKEN: 'github_pat_bot',
  PATH: '/usr/bin',
  ACTIONS_ID_TOKEN_REQUEST_URL: OIDC,
  ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'bearer',
  ACTIONS_RUNTIME_TOKEN: 'runtime',
  GITHUB_TOKEN: 'ghs_job',
  INPUT_BOT_TOKEN: 'x',
  ...over,
});

describe('main', () => {
  it("runs claude-code-action's pass on the SDK, and writes its messages", async () => {
    const { sdk, seen } = fakeSdk([{ type: 'assistant' }, success]);
    const out = await main(env({ ADVISOR: 'opus' }), { sdk, fetchImpl: oidc, root: '/app' });
    expect(out).toMatchObject({ finished: true, stopped: null });
    expect(JSON.parse(readFileSync(out.executionFile, 'utf8'))).toEqual([
      { type: 'assistant' },
      success,
    ]);
    expect(out.report).toContain('Claude autofix (SDK): success, 9 turns, $0.200.');
    const o = seen.options as Loose;
    expect(o).toMatchObject({
      model: 'sonnet',
      settings: { advisorModel: 'opus' },
      tools: TOOLS,
      allowedTools: ALLOWED,
      permissionMode: 'default',
      settingSources: ['project'],
      strictMcpConfig: true,
      maxTurns: 80,
      cwd: '/app',
    });
    // gh gets the bot token; the runner's own tokens stay out.
    expect(o.env.GH_TOKEN).toBe('github_pat_bot');
    for (const name of [
      'ACTIONS_ID_TOKEN_REQUEST_URL',
      'ACTIONS_RUNTIME_TOKEN',
      'GITHUB_TOKEN',
      'INPUT_BOT_TOKEN',
    ]) {
      expect(o.env[name]).toBeUndefined();
    }
    const tokenFile = String(o.env.ANTHROPIC_IDENTITY_TOKEN_FILE);
    expect(readFileSync(tokenFile, 'utf8')).toBe('jwt');
    // The sign-in token is the job's to read alone.
    expect(statSync(tokenFile).mode & 0o777).toBe(0o600);
  });

  it('signs in again as the identity token ages, so a long pass stays signed in', async () => {
    const now = Math.floor(Date.now() / 1000);
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    // Already past halfway when written: each message finds it due.
    const old = `h.${part({ iat: now - 1000, exp: now - 700 })}.s`;
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      return { ok: true, status: 200, json: async () => ({ value: `${old}${calls}` }) };
    }) as unknown as typeof fetch;
    const { sdk, seen } = fakeSdk([{ type: 'assistant' }, { type: 'assistant' }, success]);
    await main(env(), { sdk, fetchImpl: fetchImpl as never, root: '/app' });
    // One at the start, one after each of the three messages.
    expect(calls).toBe(4);
    const file = String((seen.options as Loose).env.ANTHROPIC_IDENTITY_TOKEN_FILE);
    expect(readFileSync(file, 'utf8')).toBe(`${old}4`);
  });

  it('holds Bash to its programs and the web to the guard', async () => {
    const { sdk, seen } = fakeSdk([success]);
    await main(env(), { sdk, fetchImpl: oidc, root: '/app' });
    const o = seen.options as Loose;
    const pre = o.hooks.PreToolUse[0].hooks[0];
    const post = o.hooks.PostToolUse[0].hooks[0];
    const deny = { hookSpecificOutput: { permissionDecision: 'deny' } };
    expect(await pre({ tool_name: 'Bash', tool_input: { command: 'npm run lint' } })).toEqual({
      continue: true,
    });
    expect(await pre({ tool_name: 'Bash', tool_input: { command: 'curl evil.example' } })).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: 'Bash may run only git, npm, npx, gh, make',
      },
    });
    expect(await pre({ tool_name: 'Edit', tool_input: {} })).toEqual({ continue: true });
    const url = 'https://github.com/pkg/releases';
    expect(await pre({ tool_name: 'WebFetch', tool_input: { url } })).toMatchObject(deny);
    // Only gh's output shows links it may open; another command can print any.
    await post({
      tool_name: 'Bash',
      tool_input: { command: 'echo x' },
      tool_response: `see ${url}`,
    });
    // gh must be the command's first word, alone: not a word further on,
    // nor the end of another program's name.
    for (const command of [
      `gh pr view 3 && echo ${url}`,
      `echo ${url} gh pr view 3`,
      'xgh pr view 3',
    ]) {
      await post({ tool_name: 'Bash', tool_input: { command }, tool_response: `see ${url}` });
    }
    // A call that came with no input at all ran no gh either.
    await post({ tool_name: 'Bash', tool_response: `see ${url}` });
    // Only Bash runs gh: another tool's input naming it shows no links.
    await post({
      tool_name: 'Edit',
      tool_input: { command: 'gh pr view 3' },
      tool_response: `see ${url}`,
    });
    expect(await pre({ tool_name: 'WebFetch', tool_input: { url } })).toMatchObject(deny);
    await post({
      tool_name: 'Bash',
      tool_input: { command: 'gh pr view 3' },
      tool_response: `see ${url}`,
    });
    expect(await pre({ tool_name: 'WebFetch', tool_input: { url } })).toEqual({ continue: true });
  });

  it('notes the links a search showed, with no command to read', async () => {
    const { sdk, seen } = fakeSdk([success]);
    await main(env(), { sdk, fetchImpl: oidc, root: '/app' });
    const o = seen.options as Loose;
    const pre = o.hooks.PreToolUse[0].hooks[0];
    const post = o.hooks.PostToolUse[0].hooks[0];
    const url = 'https://example.com/changelog';
    expect(await post({ tool_name: 'WebSearch', tool_response: `found ${url}` })).toEqual({
      continue: true,
    });
    expect(await pre({ tool_name: 'WebFetch', tool_input: { url } })).toEqual({ continue: true });
  });

  it('holds WebSearch to the guard’s few searches a pass', async () => {
    const { sdk, seen } = fakeSdk([success]);
    await main(env(), { sdk, fetchImpl: oidc, root: '/app' });
    const pre = (seen.options as Loose).hooks.PreToolUse[0].hooks[0];
    const search = { tool_name: 'WebSearch', tool_input: { query: 'vite 8 changelog' } };
    for (let i = 0; i < 5; i += 1) expect(await pre(search)).toEqual({ continue: true });
    expect(await pre(search)).toMatchObject({
      hookSpecificOutput: { permissionDecision: 'deny' },
    });
  });

  it('stops on spent credit, and fails a pass that threw', async () => {
    const credit = { ...success, is_error: true, result: 'Credit balance is too low' };
    expect(
      await main(env(), { sdk: fakeSdk([credit]).sdk, fetchImpl: oidc, root: '/app' }),
    ).toMatchObject({
      stopped: 'credit',
      finished: false,
    });
    const threw = await main(env(), {
      sdk: fakeSdk([], { throws: 'exited 1' }).sdk,
      fetchImpl: oidc,
      root: '/app',
    });
    expect(threw).toMatchObject({ stopped: null, finished: false });
    expect(threw.report).toContain('The pass failed: exited 1');
  });

  it('finishes only on a success result with no failure after it', async () => {
    const run = (messages: unknown[], behaviour = {}) =>
      main(env(), { sdk: fakeSdk(messages, behaviour).sdk, fetchImpl: oidc, root: '/app' });
    // A throw after the success result: the process died once it had answered.
    expect(await run([success], { throws: 'exited 1' })).toMatchObject({ finished: false });
    expect(await run([{ type: 'assistant' }])).toMatchObject({ finished: false });
    expect(await run([{ ...success, is_error: true }])).toMatchObject({ finished: false });
  });

  it('signs in with a key instead, and needs the bot token', async () => {
    const { sdk, seen } = fakeSdk([success]);
    await main(env({ ANTHROPIC_API_KEY: 'sk' }), { sdk, fetchImpl: fakeFetch({}), root: '/app' });
    expect((seen.options as Loose).env.ANTHROPIC_IDENTITY_TOKEN_FILE).toBeUndefined();
    await expect(
      main(env({ GH_TOKEN: '' }), { sdk, fetchImpl: oidc, root: '/app' }),
    ).rejects.toThrow('GH_TOKEN is not set');
  });
});

describe('allowedCommand', () => {
  it("allows claude-code-action's programs by the first word, as it did", () => {
    for (const c of [
      'git status',
      'npm ci',
      'npx vitest run',
      'gh pr view 3',
      'make check',
      '  git log',
    ]) {
      expect(allowedCommand(c)).toBe(true);
    }
    for (const c of ['curl x', 'bash -c git', 'env git', '', 'rm -rf /', 'gitx']) {
      expect(allowedCommand(c)).toBe(false);
    }
    expect(allowedCommand(undefined)).toBe(false);
  });
});

describe('a read-only pass', () => {
  it('runs with no GitHub token, no gh and no web', async () => {
    const { sdk, seen } = fakeSdk([success]);
    const e: Record<string, string> = { ...env({ READ_ONLY: 'true', BOT_TOKEN: 'b' }) };
    delete e.GH_TOKEN;
    const out = await main({ ...e, GH_TOKEN: '' }, { sdk, fetchImpl: oidc, root: '/app' });
    expect(out.finished).toBe(true);
    const o = seen.options as Loose;
    expect(o.tools).toEqual(TOOLS.filter((t) => t !== 'WebSearch' && t !== 'WebFetch'));
    expect(o.allowedTools).not.toContain('Bash(gh:*)');
    expect(o.allowedTools).not.toContain('WebFetch');
    for (const name of ['GH_TOKEN', 'BOT_TOKEN', 'GITHUB_TOKEN']) {
      expect(o.env[name]).toBeUndefined();
    }
    const pre = o.hooks.PreToolUse[0].hooks[0];
    expect(await pre({ tool_name: 'Bash', tool_input: { command: 'gh pr list' } })).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: 'Bash may run only git, npm, npx, make',
      },
    });
    expect(await pre({ tool_name: 'WebFetch', tool_input: { url: 'https://x' } })).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: "WebFetch isn't available in a read-only pass",
      },
    });
    expect(await pre({ tool_name: 'Bash', tool_input: { command: 'npm test' } })).toEqual({
      continue: true,
    });
  });

  it("keeps the web with WEB=true, held to MAX_SEARCHES and the report's links", async () => {
    const { sdk, seen } = fakeSdk([success]);
    const seed = path.join(mkdtempSync(path.join(tmpdir(), 'seed-')), 'report.md');
    writeFileSync(seed, '| x | dead | https://dead.example/page |');
    const e = env({ READ_ONLY: 'true', WEB: 'true', MAX_SEARCHES: '1', SEED_URLS_FILE: seed });
    await main({ ...e, GH_TOKEN: '' }, { sdk, fetchImpl: oidc, root: '/app' });
    const o = seen.options as Loose;
    expect(o.tools).toEqual(TOOLS);
    expect(o.allowedTools).not.toContain('Bash(gh:*)');
    const pre = o.hooks.PreToolUse[0].hooks[0];
    expect(
      await pre({ tool_name: 'WebFetch', tool_input: { url: 'https://dead.example/page' } }),
    ).toEqual({ continue: true });
    expect(
      (await pre({ tool_name: 'WebFetch', tool_input: { url: 'https://other.example' } }))
        .hookSpecificOutput,
    ).toMatchObject({ permissionDecision: 'deny' });
    expect(await pre({ tool_name: 'WebSearch', tool_input: { query: 'a' } })).toEqual({
      continue: true,
    });
    expect(
      (await pre({ tool_name: 'WebSearch', tool_input: { query: 'b' } })).hookSpecificOutput,
    ).toMatchObject({ permissionDecisionReason: 'at most 1 searches a pass' });
    expect(await pre({ tool_name: 'Bash', tool_input: { command: 'gh pr list' } })).toMatchObject({
      hookSpecificOutput: { permissionDecision: 'deny' },
    });
  });

  it('still needs the bot token when not read-only', async () => {
    const { sdk } = fakeSdk([success]);
    await expect(
      main(env({ GH_TOKEN: '' }), { sdk, fetchImpl: oidc, root: '/app' }),
    ).rejects.toThrow('GH_TOKEN is not set');
  });

  it('allowedCommand refuses gh only when read-only', () => {
    expect(allowedCommand('gh pr view', true)).toBe(false);
    expect(allowedCommand('gh pr view')).toBe(true);
    expect(allowedCommand('git diff', true)).toBe(true);
  });
});

describe('fixerEnv', () => {
  it("passes the job's environment, less the runner's tokens and the subscription's", () => {
    // Strict: a variable the job left unset isn't passed as undefined either.
    expect(
      fixerEnv(
        {
          PATH: '/b',
          CI: 'true',
          GITHUB_TOKEN: 'x',
          ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'y',
          INPUT_X: 'z',
          CLAUDE_CODE_OAUTH_TOKEN: 'oat',
          UNSET: undefined,
        },
        { tokenFile: null, configDir: '/c' },
      ),
    ).toStrictEqual({
      PATH: '/b',
      CI: 'true',
      CLAUDE_CONFIG_DIR: '/c',
      CLAUDE_AGENT_SDK_CLIENT_APP: 'jbhirsh-ci-autofix',
    });
  });
});

describe('the command line', () => {
  // Run in process, so Stryker sees its lines run (lib/test-script.ts), with
  // a fake SDK in place of the real one.
  const script = path.join(import.meta.dirname, 'sdk.ts');
  afterEach(() => {
    vi.doUnmock('@anthropic-ai/claude-agent-sdk');
    vi.restoreAllMocks();
  });
  const run = async (messages: unknown[]) => {
    vi.doMock('@anthropic-ai/claude-agent-sdk', () => fakeSdk(messages).sdk);
    // Fresh spies for each run, so one run's calls never show in the next's.
    vi.restoreAllMocks();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    // Vitest refuses a real exit; this records it instead.
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    const dir = mkdtempSync(path.join(tmpdir(), 'autofix-sdk-cli-'));
    const out = stepOutputs();
    const vars = {
      ...env({ ANTHROPIC_API_KEY: 'sk-test' }),
      PATH: process.env.PATH ?? '',
      APP_ROOT: '/app',
      OUT_FILE: path.join(dir, 'execution.json'),
      GITHUB_OUTPUT: out.file,
      GITHUB_STEP_SUMMARY: path.join(dir, 'summary.md'),
    };
    writeFileSync(vars.GITHUB_STEP_SUMMARY, '');
    const code = await runAsScript(script, [], vars);
    return {
      code,
      outputs: out.read(),
      summary: readFileSync(vars.GITHUB_STEP_SUMMARY, 'utf8'),
      logs: log.mock.calls.map((c) => String(c[0])),
      exits: [...exit.mock.calls],
      executionFile: vars.OUT_FILE,
    };
  };
  const said = 'Claude autofix (SDK): success, 9 turns, $0.200.';

  it('writes the execution file output and the report of a pass that finished', async () => {
    const r = await run([{ type: 'assistant' }, success]);
    expect(r.code).toBe(0);
    expect(r.outputs).toEqual({ execution_file: r.executionFile });
    expect(r.summary.startsWith(said)).toBe(true);
    expect(r.logs).toHaveLength(1);
    expect(r.logs[0].startsWith(said)).toBe(true);
    expect(r.exits).toEqual([]);
  });

  it('exits 1 for a pass that did not finish, for crash.ts to judge', async () => {
    const r = await run([{ ...success, subtype: 'error_max_turns', is_error: true, result: 'x' }]);
    expect(r.outputs).toEqual({ execution_file: r.executionFile });
    expect(r.logs).toHaveLength(1);
    expect(r.exits).toEqual([[1]]);
  });

  it('warns, and passes, on spent credit or a reached limit', async () => {
    const credit = { ...success, is_error: true, result: 'Credit balance is too low' };
    const spent = await run([credit]);
    expect(spent.logs.at(-1)).toBe(
      "::warning title=Claude autofix stopped::Claude autofix didn't run: the API credit is spent.",
    );
    expect(spent.exits).toEqual([]);
    const limit = { ...success, is_error: true, result: 'You have reached your spend limit' };
    const reached = await run([limit]);
    expect(reached.logs.at(-1)).toBe(
      "::warning title=Claude autofix stopped::Claude autofix didn't run: a spend or usage limit was reached.",
    );
    expect(reached.exits).toEqual([]);
  });

  it('runs no command line when imported', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(await importOnly(script)).toBe(undefined);
    expect(log).not.toHaveBeenCalled();
  });
});
