// What the unit and integration tests of sdk share.

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fakeFetch } from './fakeFetch.ts';

export const OIDC = 'https://oidc.example/token?x=1';

/**
 * Anything the fake SDK was handed: options, servers, tools, hooks. Read loosely, as the tests poke
 * at its parts.
 */
export type Loose = { [key: string]: Loose } & ((...args: unknown[]) => Promise<Loose>);

/**
 * A fake Agent SDK: records options and yields messages (`then`'s from the second query); `throws`
 * throws after.
 */
export function fakeSdk(messages: unknown[], behaviour: { throws?: string; then?: unknown[] } = {}) {
  const seen: { prompt?: string; options?: Loose; calls: { prompt: string; options: Loose }[] } = {
    calls: [],
  };
  const sdk = {
    createSdkMcpServer: (server: { name: string; tools: unknown[] }) => ({
      type: 'sdk',
      ...server,
    }),
    tool: (name: string, description: string, schema: unknown, handler: (args: unknown) => Promise<unknown>) => ({
      name,
      description,
      schema,
      handler,
    }),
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

export const success = {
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

export function env(over: Record<string, string> = {}): Record<string, string> {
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

export const oidc = fakeFetch({
  [`GET ${OIDC}&audience=${encodeURIComponent('https://api.anthropic.com')}`]: [200, { value: 'jwt-1' }],
});
