import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { program } from '../lib/test-programs.ts';
import { runAsScript } from '../lib/test-script.ts';
import './comment.ts';

vi.mock('node:child_process', async () => (await import('../lib/test-programs.ts')).childProcess);

const REPO = 'jbhirsh/BoardGames';

describe('main', () => {
  it("runs as a script, downloading the run's job-summary artifacts with gh", async () => {
    // A gh that has no artifacts.
    const asked: string[][] = [];
    program('gh', (args) => {
      asked.push(args);
      return { status: 1, stderr: 'no artifact matches any of the names or patterns provided\n' };
    });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const file = fileURLToPath(new URL('./comment.ts', import.meta.url));
      await runAsScript(file, [], {
        GITHUB_REPOSITORY: REPO,
        RUN_ID: '9',
      });
      expect(log.mock.calls.map((c): unknown => c[0])).toEqual(['Run 9 has no job reports, so no comment.']);
    } finally {
      log.mockRestore();
    }
    // One call, and only the download.
    expect(asked).toEqual([
      ['run', 'download', '9', '--repo', REPO, '--pattern', 'job-summary-*', '--dir', expect.any(String)],
    ]);
    expect(path.basename(asked[0][8])).toMatch(/^job-reports-comment-/);
  });
});
