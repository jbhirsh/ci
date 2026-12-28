import { afterEach, describe, expect, it, vi } from 'vitest';
import { MergeTokenError, enable } from './enable.ts';

afterEach(() => vi.restoreAllMocks());

const PR = {
  state: 'OPEN',
  author: { login: 'app/dependabot' },
  headRefName: 'dependabot/npm_and_yarn/all-updates-123',
  autoMergeRequest: null,
  headRefOid: 'c'.repeat(40),
};
const env = { GITHUB_REPOSITORY: 'jbhirsh/sift', PR_NUMBER: '208' };
const config = Buffer.from(JSON.stringify({ 'visual-review': {} })).toString('base64');

/** The statuses GitHub lists for a commit: `Visual changes` saying `description`, or none. */
const statuses = (description: string, login = 'github-actions[bot]') =>
  JSON.stringify(description ? [{ id: 1, context: 'Visual changes', description, creator: { login } }] : []);

/** A gh that answers by command, with the output as gh prints it: a newline last. */
const gh = (status: string, content = `${config}\n`, calls: string[][] = []) => {
  return (args: string[]) => {
    calls.push(args);
    if (args[0] === 'pr' && args[1] === 'view') return JSON.stringify(PR);
    if (args[1]?.endsWith('/contents/.github/ci.json')) return content;
    if (args[1]?.includes('/rules/branches/')) return '[]\n';
    if (args[1]?.includes('/statuses')) return status;
    return '';
  };
};

describe('the visual review gate, on its edges', () => {
  it('reads what gh prints with its trailing newline', () => {
    expect(enable(env, gh(`${statuses('No visual changes')}\n`))).toBe('#208: turning auto-merge on');
  });
  it('takes a settings file that prints as only a newline for no settings, and a blank status for none yet', () => {
    expect(enable(env, gh('[]\n', '\n'))).toBe('#208: turning auto-merge on');
    expect(enable(env, gh(`${statuses('')}\n`))).toBe('#208: waiting for Visual changes on its head');
  });
});

describe('enable, on its edges', () => {
  it('looks a PR up by its branch only when there is no number', () => {
    const calls: string[][] = [];
    const run = (args: string[]) => {
      calls.push(args);
      if (args[0] === 'pr' && args[1] === 'list') return '9\n';
      if (args[0] === 'pr' && args[1] === 'view') return JSON.stringify({ ...PR, headRefOid: '' });
      return '';
    };
    enable({ ...env, HEAD_BRANCH: 'b' }, run);
    expect(calls.filter((a) => a[1] === 'list')).toEqual([]);
    calls.length = 0;
    expect(enable({ GITHUB_REPOSITORY: 'o/r', PR_NUMBER: '' }, run)).toBe('no open PR for this run');
    expect(enable({ GITHUB_REPOSITORY: 'o/r' }, run)).toBe('no open PR for this run');
    expect(calls).toEqual([]);
    enable({ GITHUB_REPOSITORY: 'o/r', HEAD_BRANCH: 'b' }, run);
    expect(calls.filter((a) => a[1] === 'list')).toHaveLength(1);
  });
  it('warns on the Actions log, as a workflow command, when it merges without the bot token', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    enable(env, gh(statuses('No visual changes')));
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toMatch(/^::warning::jbhirsh\/sift#208: no BOT_PR_TOKEN, /);
  });
  it("reports the first line of gh's reason, whatever space surrounds it, and keeps the cause", () => {
    const merge = () => {
      throw Object.assign(new Error('Command failed'), {
        stderr: '\n  HTTP 403: Resource not accessible\nmore text\n\n',
      });
    };
    let thrown: unknown;
    try {
      enable(env, gh(statuses('No visual changes')), { merge, warn: () => {} });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(MergeTokenError);
    expect((thrown as Error).message).toContain('(HTTP 403: Resource not accessible): it needs Contents');
    expect(((thrown as Error).cause as Error).message).toBe('Command failed');
  });
});
