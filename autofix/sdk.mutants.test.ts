import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createGuard } from '../review/guard.ts';

// Loaded afresh for each test, or Stryker would miss changes to its constants.
let ALLOWED: (typeof import('./sdk.ts'))['ALLOWED'];
let TOOLS: (typeof import('./sdk.ts'))['TOOLS'];
let allowedCommand: (typeof import('./sdk.ts'))['allowedCommand'];
let fixerEnv: (typeof import('./sdk.ts'))['fixerEnv'];
let queryOptions: (typeof import('./sdk.ts'))['queryOptions'];
beforeEach(async () => {
  vi.resetModules();
  ({ ALLOWED, TOOLS, allowedCommand, fixerEnv, queryOptions } = await import('./sdk.ts'));
});

const guard = createGuard({ roots: ['/app'], cwd: '/app' });
const options = (over: { readOnly?: boolean; web?: boolean } = {}) =>
  queryOptions({ cwd: '/app', advisor: null, env: {}, guard, ...over });

describe('what the fixer is given', () => {
  it('lists its tools and what is approved, exactly', () => {
    expect(TOOLS).toEqual(['Read', 'Edit', 'Write', 'Glob', 'Grep', 'Agent', 'Bash', 'WebSearch', 'WebFetch']);
    expect(ALLOWED).toEqual([
      'Read',
      'Edit',
      'Write',
      'Glob',
      'Grep',
      'Agent',
      'WebSearch',
      'WebFetch',
      'Bash(git:*)',
      'Bash(npm:*)',
      'Bash(npx:*)',
      'Bash(gh:*)',
      'Bash(make:*)',
    ]);
  });

  it('starts as a pass with the web and gh, unless it is told to be read-only', () => {
    expect(options().tools).toEqual(TOOLS);
    expect(options().allowedTools).toEqual(ALLOWED);
    expect(options({ readOnly: true }).tools).not.toContain('WebSearch');
    expect(options({ readOnly: true }).allowedTools).not.toContain('Bash(gh:*)');
  });

  it('gives a read-only pass the web only when it asks for it, never gh', () => {
    expect(options({ readOnly: true }).tools).not.toContain('WebFetch');
    const web = options({ readOnly: true, web: true });
    expect(web.tools).toContain('WebSearch');
    expect(web.tools).toContain('WebFetch');
    expect(web.allowedTools).not.toContain('Bash(gh:*)');
  });
});

describe('allowedCommand', () => {
  it.each(['git', 'npm', 'npx', 'gh', 'make'])('lets a pass start %s', (program) => {
    expect(allowedCommand(`${program} x`)).toBe(true);
  });

  it('keeps gh from a read-only pass, and only gh', () => {
    expect(allowedCommand('gh pr view', true)).toBe(false);
    expect(allowedCommand('git status', true)).toBe(true);
  });
});

describe('fixerEnv, which variables it keeps', () => {
  const kept = (names: string[], readOnly?: boolean) =>
    Object.keys(
      fixerEnv(Object.fromEntries(names.map((n) => [n, 'v'])), {
        tokenFile: null,
        configDir: '/c',
        readOnly,
      }),
    ).filter((n) => names.includes(n));

  it('drops the runner and subscription tokens by their whole names', () => {
    expect(
      kept([
        'ACTIONS_ID_TOKEN_REQUEST_URL',
        'ACTIONS_RUNTIME_TOKEN',
        'GITHUB_TOKEN',
        'INPUT_BOT_TOKEN',
        'CLAUDE_CODE_OAUTH_TOKEN',
      ]),
    ).toEqual([]);
  });

  it('keeps a name that only contains one of them', () => {
    const names = [
      'MY_ACTIONS_ID_TOKEN_REQUEST_URL',
      'ACTIONS_RUNTIME_TOKEN_X',
      'GITHUB_TOKEN_X',
      'MY_GITHUB_TOKEN',
      'MY_INPUT_X',
      'CLAUDE_CODE_OAUTH_TOKEN_X',
    ];
    expect(kept(names)).toEqual(names);
  });

  it('holds the bot token back only from a read-only pass', () => {
    const tokens = ['GH_TOKEN', 'GITHUB_TOKEN', 'BOT_TOKEN', 'GH_ENTERPRISE_TOKEN'];
    expect(kept(['GH_TOKEN', 'BOT_TOKEN', 'GH_ENTERPRISE_TOKEN'])).toEqual([
      'GH_TOKEN',
      'BOT_TOKEN',
      'GH_ENTERPRISE_TOKEN',
    ]);
    expect(kept(tokens, true)).toEqual([]);
    const near = ['MY_GH_TOKEN', 'GH_TOKEN_X', 'BOT_TOKEN_X', 'X_BOT_TOKEN', 'GH_ENTERPRISE_TOKEN_X'];
    expect(kept(near, true)).toEqual(near);
  });
});
