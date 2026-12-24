import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runAsScript } from '../lib/test-script.ts';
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

describe('the command line', () => {
  /** A gh on the PATH that logs each call with its token, and fails a merge as its script says. */
  const setup = (mergeScript: string) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'enable-cli-'));
    const bin = path.join(dir, 'bin');
    mkdirSync(bin);
    const calls = path.join(dir, 'calls.txt');
    writeFileSync(
      path.join(bin, 'gh'),
      `#!/bin/sh
echo "$GH_TOKEN|$*" >> "${calls}"
case "$1 $2" in
  "pr view") echo '${JSON.stringify(PR)}' ;;
  "pr merge") ${mergeScript} ;;
  "api repos/jbhirsh/sift/contents/.github/ci.json") echo "gh: Not Found (HTTP 404)" >&2; exit 1 ;;
esac
`,
    );
    chmodSync(path.join(bin, 'gh'), 0o755);
    const summary = path.join(dir, 'summary.md');
    writeFileSync(summary, '');
    const environment = (more: Record<string, string> = {}) => ({
      PATH: `${bin}:${process.env.PATH}`,
      GITHUB_REPOSITORY: 'jbhirsh/sift',
      PR_NUMBER: '208',
      GH_TOKEN: 'actions',
      GITHUB_STEP_SUMMARY: summary,
      ...more,
    });
    return { calls, summary, environment };
  };
  const file = new URL('./enable.ts', import.meta.url).pathname;

  it('reads with the ambient token and merges with the bot token, printing what it did', async () => {
    const app = setup('true');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(await runAsScript(file, [], app.environment({ MERGE_TOKEN: 'bot' }))).toBe(0);
    expect(log).toHaveBeenCalledWith('#208: turning auto-merge on');
    const calls = readFileSync(app.calls, 'utf8').trim().split('\n');
    expect(calls).toContain(
      'actions|pr view 208 --repo jbhirsh/sift --json state,author,headRefName,autoMergeRequest,headRefOid,isDraft,labels,isCrossRepository',
    );
    expect(calls).toContain('bot|pr merge 208 --repo jbhirsh/sift --auto --rebase');
  });
  it('merges with the ambient token, warning, when there is no bot token', async () => {
    const app = setup('true');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(await runAsScript(file, [], app.environment())).toBe(0);
    expect(log.mock.calls.map((c) => String(c[0])).join('\n')).toMatch(/::warning::.*no BOT_PR_TOKEN/);
    expect(readFileSync(app.calls, 'utf8')).toContain('actions|pr merge 208');
  });
  it('fails the job, with an error annotation and a summary, when GitHub refuses the bot token', async () => {
    const app = setup(`echo "GraphQL: Resource not accessible by personal access token" >&2; exit 1`);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(await runAsScript(file, [], app.environment({ MERGE_TOKEN: 'bot' }))).toBe(1);
    expect(log).toHaveBeenCalledWith(
      expect.stringMatching(/^::error title=Auto-merge refused::BOT_PR_TOKEN couldn't turn auto-merge on/),
    );
    expect(readFileSync(app.summary, 'utf8')).toMatch(/^\*\*Auto-merge refused:\*\* BOT_PR_TOKEN/);
  });
  it('lets any other failure through', async () => {
    const app = setup(`echo "HTTP 502 bad gateway" >&2; exit 1`);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await expect(runAsScript(file, [], app.environment({ MERGE_TOKEN: 'bot' }))).rejects.toThrow();
  });
});
