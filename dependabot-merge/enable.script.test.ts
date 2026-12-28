import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { program } from '../lib/test-programs.ts';
import type { Program } from '../lib/test-programs.ts';
import { runAsScript } from '../lib/test-script.ts';
import './enable.ts';

vi.mock('node:child_process', async () => (await import('../lib/test-programs.ts')).childProcess);

afterEach(() => vi.restoreAllMocks());

const PR = {
  state: 'OPEN',
  author: { login: 'app/dependabot' },
  headRefName: 'dependabot/npm_and_yarn/all-updates-123',
  autoMergeRequest: null,
  headRefOid: 'c'.repeat(40),
};

describe('the command line', () => {
  /** A gh that logs each call with its token, and ends a merge this way. */
  const setup = (merge: ReturnType<Program>) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'enable-cli-'));
    const calls: string[] = [];
    program('gh', (args, { env }) => {
      if (env.KEPT !== 'kept') throw new Error('gh lost the rest of the environment');
      calls.push(`${env.GH_TOKEN}|${args.join(' ')}`);
      if (args[0] === 'pr') return args[1] === 'view' ? JSON.stringify(PR) : merge;
      if (args[1] === 'repos/jbhirsh/sift/contents/.github/ci.json') {
        return { status: 1, stderr: 'gh: Not Found (HTTP 404)\n' };
      }
      return '';
    });
    const summary = path.join(dir, 'summary.md');
    writeFileSync(summary, '');
    const environment = (more: Record<string, string> = {}) => ({
      GITHUB_REPOSITORY: 'jbhirsh/sift',
      PR_NUMBER: '208',
      GH_TOKEN: 'actions',
      KEPT: 'kept',
      GITHUB_STEP_SUMMARY: summary,
      ...more,
    });
    return { calls, summary, environment };
  };
  const file = new URL('./enable.ts', import.meta.url).pathname;

  it('reads with the ambient token and merges with the bot token, printing what it did', async () => {
    const app = setup('');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(await runAsScript(file, [], app.environment({ MERGE_TOKEN: 'bot' }))).toBe(0);
    expect(log).toHaveBeenCalledWith('#208: turning auto-merge on');
    expect(app.calls).toContain(
      'actions|pr view 208 --repo jbhirsh/sift --json state,author,headRefName,autoMergeRequest,headRefOid,isDraft,labels,isCrossRepository',
    );
    expect(app.calls).toContain('bot|pr merge 208 --repo jbhirsh/sift --auto --rebase');
  });
  it('merges with the ambient token, warning, when there is no bot token', async () => {
    const app = setup('');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(await runAsScript(file, [], app.environment())).toBe(0);
    expect(log.mock.calls.map((c) => String(c[0])).join('\n')).toMatch(/::warning::.*no BOT_PR_TOKEN/);
    expect(app.calls).toContainEqual(expect.stringMatching(/^actions\|pr merge 208 /));
  });
  it('fails the job, with an error annotation and a summary, when GitHub refuses the bot token', async () => {
    const app = setup({ status: 1, stderr: 'GraphQL: Resource not accessible by personal access token\n' });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(await runAsScript(file, [], app.environment({ MERGE_TOKEN: 'bot' }))).toBe(1);
    expect(log).toHaveBeenCalledWith(
      expect.stringMatching(/^::error title=Auto-merge refused::BOT_PR_TOKEN couldn't turn auto-merge on/),
    );
    expect(readFileSync(app.summary, 'utf8')).toMatch(/^\*\*Auto-merge refused:\*\* BOT_PR_TOKEN/);
  });
  it('lets any other failure through', async () => {
    const app = setup({ status: 1, stderr: 'HTTP 502 bad gateway\n' });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await expect(runAsScript(file, [], app.environment({ MERGE_TOKEN: 'bot' }))).rejects.toThrow();
  });
});
