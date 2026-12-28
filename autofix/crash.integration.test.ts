import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runAsScript, stepOutputs } from '../lib/test-script.ts';
import { failedBody, markerFor, releasedBody } from './crash.ts';
import { ENV, FOOTER, NEW, SHA, URL, ran } from './test-crash.ts';

describe('the command line', () => {
  // Run in process, so Stryker sees these lines (lib/test-script.ts), with
  // fake, logging gh and git.
  const script = path.join(import.meta.dirname, 'crash.ts');
  afterEach(() => {
    vi.restoreAllMocks();
  });
  const run = async (args: string[], { head = SHA, file = null as string | null, pages = [] as unknown[][] } = {}) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'autofix-crash-cli-'));
    const bin = path.join(dir, 'bin');
    mkdirSync(bin);
    const fake = (name: string, body: string) => {
      writeFileSync(path.join(bin, name), `#!/bin/sh\necho "${name} $*" >> "$FAKE_LOG"\n${body}`);
      chmodSync(path.join(bin, name), 0o755);
    };
    fake(
      'gh',
      [
        'case "$*" in',
        '  *--jq*) echo "$FAKE_HEAD" ;;',
        '  *--slurp*) cat "$FAKE_PAGES" ;;',
        '  *-) cat >> "$FAKE_LOG"; echo >> "$FAKE_LOG" ;;',
        'esac',
        '',
      ].join('\n'),
    );
    fake('git', '');
    const out = stepOutputs();
    const executionFile = path.join(dir, 'execution.json');
    if (file !== null) writeFileSync(executionFile, file);
    const vars = {
      ...ENV,
      PATH: `${bin}${path.delimiter}${process.env.PATH}`,
      EXECUTION_FILE: executionFile,
      GITHUB_OUTPUT: out.file,
      FAKE_LOG: path.join(dir, 'log'),
      FAKE_HEAD: head,
      FAKE_PAGES: path.join(dir, 'pages.json'),
    };
    writeFileSync(vars.FAKE_LOG, '');
    writeFileSync(vars.FAKE_PAGES, JSON.stringify(pages));
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const code = await runAsScript(script, args, vars);
    return {
      code,
      outputs: out.read(),
      calls: readFileSync(vars.FAKE_LOG, 'utf8'),
      logs: log.mock.calls.map((c) => String(c[0])),
      fileLeft: existsSync(executionFile),
    };
  };
  const headCall = `gh api repos/jbhirsh/app/pulls/7 --jq .head.sha`;

  it('retries a crash from a clean head, removing its file', async () => {
    const r = await run(['retry'], { file: '[]' });
    expect(r).toEqual({
      code: 0,
      outputs: { retry: 'true', report: 'false' },
      calls: `${headCall}\ngit reset --hard ${SHA}\ngit clean -ffd\n`,
      logs: ['Claude never got to work: trying once more'],
      fileLeft: false,
    });
  });

  it('retries a crash that left no file at all', async () => {
    const r = await run(['retry']);
    expect(r.code).toBe(0);
    expect(r.outputs).toEqual({ retry: 'true', report: 'false' });
  });

  it('reads the file a run left, and reports it rather than retrying', async () => {
    const r = await run(['retry'], { file: ran });
    expect(r).toMatchObject({
      code: 0,
      outputs: { retry: 'false', report: 'true' },
      calls: `${headCall}\n`,
      fileLeft: true,
    });
  });

  it('leaves a fixer that pushed to its new head', async () => {
    const r = await run(['retry'], { head: NEW });
    expect(r.outputs).toEqual({ retry: 'false', report: 'false' });
    expect(r.logs).toEqual([`The fixer pushed ${NEW} before failing; the runs on it carry on`]);
  });

  it('comments on a run that failed, and exits 1', async () => {
    const r = await run(['report', 'review'], { file: ran });
    expect(r.code).toBe(1);
    // What gh read on stdin, then the fake's own newline.
    expect(r.calls).toBe(
      `${headCall}\ngh pr comment 7 --repo jbhirsh/app --body-file -\n${failedBody('review', SHA, URL)}\n`,
    );
    expect(r.logs).toEqual(['Claude ran and failed: commented']);
  });

  it("releases the bot's marker, from any page of the comments, and exits 1", async () => {
    const body = `${markerFor('ci', SHA)}\nAttempt 1 of 2.${FOOTER}`;
    const r = await run(['report', 'ci'], {
      pages: [[{ id: 1, user: { login: 'someone' }, body }], [{ id: 2, user: { login: 'github-actions[bot]' }, body }]],
    });
    expect(r.code).toBe(1);
    expect(r.calls).toBe(
      [
        headCall,
        'gh api --paginate --slurp repos/jbhirsh/app/issues/7/comments',
        'gh api -X PATCH repos/jbhirsh/app/issues/comments/2 -F body=@-',
        `${releasedBody(body, 'ci', SHA, URL)}\n`,
      ].join('\n'),
    );
    expect(r.logs).toEqual(['Claude never got to work, twice: released the marker']);
  });
});
