import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { runAsScript } from '../lib/test-script.ts';
import './comment.ts';

const REPO = 'jbhirsh/BoardGames';

describe('main', () => {
  it("runs as a script, downloading the run's job-summary artifacts with gh", async () => {
    // A gh that writes down what it was asked, and has no artifacts.
    const bin = mkdtempSync(path.join(tmpdir(), 'gh-'));
    const seen = path.join(bin, 'args');
    writeFileSync(
      path.join(bin, 'gh'),
      `#!/bin/sh\nprintf '%s\\n' "$@" '--' >> '${seen}'\necho 'no artifact matches any of the names or patterns provided' >&2\nexit 1\n`,
    );
    chmodSync(path.join(bin, 'gh'), 0o755);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const file = fileURLToPath(new URL('./comment.ts', import.meta.url));
      await runAsScript(file, [], {
        PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
        GITHUB_REPOSITORY: REPO,
        RUN_ID: '9',
      });
      expect(log.mock.calls.map((c) => c[0])).toEqual(['Run 9 has no job reports, so no comment.']);
    } finally {
      log.mockRestore();
    }
    // One call, and only the download.
    const args = readFileSync(seen, 'utf8').split('\n');
    expect(args.filter((a) => a === '--')).toHaveLength(1);
    expect(args.slice(0, 8)).toEqual(['run', 'download', '9', '--repo', REPO, '--pattern', 'job-summary-*', '--dir']);
    expect(path.basename(args[8])).toMatch(/^job-reports-comment-/);
    expect(args.slice(9)).toEqual(['--', '']);
  });
});
