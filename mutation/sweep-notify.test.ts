import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { bodyFor, failedParts, gh, main, notify, TITLE, LABEL } from './sweep-notify.ts';

const env = { repo: 'o/r', runUrl: 'https://github.com/o/r/actions/runs/1', sha: 'abcdef1234567' };

describe('failedParts', () => {
  it('names the parts that failed, not those that passed, were skipped or were cancelled', () => {
    expect(
      failedParts({
        plan: 'success',
        shard: 'failure',
        merge: 'failure',
        x: 'cancelled',
        y: 'skipped',
      }),
    ).toEqual(['shard', 'merge']);
    expect(failedParts({ plan: 'success', shard: 'success', merge: 'success' })).toEqual([]);
  });
});

describe('bodyFor', () => {
  it('links the run, names the parts and the short commit', () => {
    const body = bodyFor(['shard', 'merge'], env.runUrl, env.sha);
    expect(body).toContain(env.runUrl);
    expect(body).toContain('`shard`, `merge`');
    expect(body).toContain('abcdef1234');
    expect(body).not.toContain('abcdef12345');
  });
});

describe('notify', () => {
  const recorder = (open: unknown[]) => {
    const calls: { args: string[]; input?: string }[] = [];
    const call = (args: string[], input?: string) => {
      calls.push({ args, input });
      if (args[0] === 'api' && args.includes('-X')) return JSON.stringify({ number: 7 });
      return JSON.stringify(open);
    };
    return { calls, call };
  };

  it("comments on Claude's open fix first", () => {
    const { calls, call } = recorder([
      { number: 3, title: TITLE },
      { number: 4, title: 'Another PR', pull_request: {}, labels: [{ name: 'other' }] },
      { number: 5, title: 'Fix the sweep', pull_request: {}, labels: [{ name: 'bug' }, { name: LABEL }] },
    ]);
    expect(notify({ shard: 'failure' }, env, call)).toBe(5);
    expect(calls.at(-1)!.args).toContain('repos/o/r/issues/5/comments');
  });

  it('opens nothing when nothing failed', () => {
    const { calls, call } = recorder([]);
    expect(notify({ merge: 'success' }, env, call)).toBeNull();
    expect(calls).toEqual([]);
  });

  it('opens one issue when none is open', () => {
    const { calls, call } = recorder([{ number: 3, title: 'Something else' }]);
    expect(notify({ shard: 'failure' }, env, call)).toBe(7);
    const post = calls.at(-1)!;
    expect(post.args).toContain('repos/o/r/issues');
    expect(JSON.parse(post.input!).title).toBe(TITLE);
  });

  it('comments on the open issue instead of opening a second, and ignores a pull request of that title', () => {
    const { calls, call } = recorder([
      { number: 4, title: TITLE, pull_request: {} },
      { number: 5, title: TITLE },
    ]);
    expect(notify({ merge: 'failure' }, env, call)).toBe(5);
    expect(calls.at(-1)!.args).toContain('repos/o/r/issues/5/comments');
  });
});

describe('main', () => {
  const vars = { GITHUB_REPOSITORY: 'o/r', RUN_URL: 'u', SHA: 'abcdef1234567' };
  const call = (args: string[]) => (args.includes('-X') ? '{"number":9}' : '[]');

  it('says what it reported, or that nothing failed', () => {
    expect(main({ ...vars, RESULTS: '{"merge":"failure"}' }, call)).toBe('Reported on issue #9.');
    expect(main({ ...vars, RESULTS: '{"merge":"success"}' }, call)).toBe('Nothing failed.');
    expect(main(vars, call)).toBe('Nothing failed.');
  });
});

describe('payloads and defaults', () => {
  it('posts the body as the comment, and fills missing variables with empty text', () => {
    const calls: { args: string[]; input?: string }[] = [];
    const call = (args: string[], input?: string) => {
      calls.push({ args, input });
      return args.includes('-X') ? '{"number":9}' : JSON.stringify([{ number: 2, title: TITLE }]);
    };
    expect(main({ RESULTS: '{"merge":"failure"}' }, call)).toBe('Reported on issue #2.');
    expect(calls[0]!.args).toEqual(['api', 'repos//issues?state=open&per_page=100']);
    expect(JSON.parse(calls[1]!.input!)).toEqual({ body: bodyFor(['merge'], '', '') });
    expect(calls[1]!.input).toContain('mutation sweep of `` failed: [the run]()');
  });
});

describe('gh', () => {
  const withStub = (script: string, run: () => void) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'gh-'));
    const stub = path.join(dir, 'gh');
    writeFileSync(stub, `#!/bin/sh\n${script}\n`);
    chmodSync(stub, 0o755);
    const was = process.env.PATH;
    process.env.PATH = `${dir}:${was}`;
    try {
      run();
    } finally {
      process.env.PATH = was;
    }
  };

  it('returns what gh printed, passing its input on', () => {
    withStub('cat; echo " $1"', () => expect(gh(['api'], 'body')).toBe('body api\n'));
  });

  it('names only the first three arguments in its failure message', () => {
    withStub('exit 1', () => {
      expect(() => gh(['api', '-X', 'POST', 'secret-path'])).toThrow(/^gh api -X POST failed: /);
    });
  });

  it("throws with gh's own message when it fails", () => {
    withStub('echo nope >&2; exit 1', () => expect(() => gh(['api', 'x'])).toThrow(/nope/));
  });
});
