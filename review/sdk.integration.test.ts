import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { fakeFetch } from './fakeFetch.ts';
import { github, type Fetch } from './github.ts';
import { main } from './sdk.ts';
import { appGit, testApp } from './testApp.ts';
import * as tools from './tools.ts';
import { OIDC, env, fakeSdk, oidc, success } from './test-sdk.ts';
import type { Loose } from './test-sdk.ts';

describe('main', () => {
  it('hands each tool its arguments, and each server loads up front', async () => {
    // A PR's checkout: origin/dev is its base, and HEAD one commit on.
    const root = testApp({ 'a.ts': 'one\n' });
    const git = (...args: string[]) => appGit(root, ...args).trim();
    git('update-ref', 'refs/remotes/origin/dev', 'HEAD');
    writeFileSync(path.join(root, 'a.ts'), 'two\n');
    git('commit', '-q', '--no-gpg-sign', '-am', 'change a');
    const headSha = git('rev-parse', 'HEAD');
    const routes: Record<string, [number, unknown]> = {
      'GET https://api.github.com/repos/o/r/pulls/7': [200, { title: 'T', body: 'B' }],
      'GET https://api.github.com/repos/o/r/pulls/7/comments?per_page=100': [200, []],
      'GET https://api.github.com/repos/o/r/issues/7/comments?per_page=100': [200, []],
    };
    const fetchImpl: Fetch = (url, init) => (url.startsWith(OIDC) ? oidc(url, init) : fakeFetch(routes)(url, init));
    const { sdk, seen } = fakeSdk([success]);
    await main(env({ BASE_REF: 'dev', HEAD_SHA: headSha }), { sdk, fetchImpl, root });
    const ctx = {
      repoDir: root,
      base: 'dev',
      repo: 'o/r',
      pr: '7',
      headSha,
      api: github('ghs_claude', fetchImpl),
    };
    const servers = (seen.options as Loose).mcpServers;
    expect(servers.review.alwaysLoad).toBe(true);
    expect(servers.github_inline_comment.alwaysLoad).toBe(true);
    type Tool = { name: string; schema: Record<string, unknown>; handler: Loose };
    const all = [
      ...(servers.review.tools as unknown as Tool[]),
      ...(servers.github_inline_comment.tools as unknown as Tool[]),
    ];
    const byName = Object.fromEntries(all.map((t) => [t.name, t]));
    const wrapped = async (r: tools.Result | Promise<tools.Result>) => {
      const { text, isError } = await r;
      return { content: [{ type: 'text', text }], isError: isError === true };
    };
    const cases: [string, Record<string, unknown>, Promise<unknown>, string[]][] = [
      ['diff', { paths: ['a.ts'] }, wrapped(tools.diff(ctx, { paths: ['a.ts'] })), ['paths', 'part']],
      ['diff_list', {}, wrapped(tools.listing(ctx, '--name-status')), []],
      ['diff_stat', {}, wrapped(tools.listing(ctx, '--stat')), []],
      [
        'show',
        { ref: 'origin/dev', path: 'a.ts' },
        wrapped(tools.show(ctx, { ref: 'origin/dev', path: 'a.ts' })),
        ['ref', 'path'],
      ],
      ['log', {}, wrapped(tools.log(ctx)), []],
      ['commit', { sha: headSha }, wrapped(tools.commit(ctx, { sha: headSha })), ['sha']],
      ['pr', {}, wrapped(tools.pr(ctx)), []],
      ['post_summary', { body: ' ' }, wrapped(tools.postSummary(ctx, { body: ' ' })), ['body']],
      [
        'create_inline_comment',
        { path: 'nope.ts', line: 1, body: 'x' },
        wrapped(tools.inlineComment(ctx, { path: 'nope.ts', line: 1, body: 'x' })),
        ['path', 'line', 'startLine', 'side', 'body'],
      ],
    ];
    for (const [name, args, expected, keys] of cases) {
      expect(await byName[name].handler(args), name).toEqual(await expected);
      expect(Object.keys(byName[name].schema), name).toEqual(keys);
    }
    // A tool that answered is no error; the base is BASE_REF's.
    expect(await byName.show.handler({ ref: 'origin/dev', path: 'a.ts' })).toEqual({
      content: [{ type: 'text', text: 'one\n' }],
      isError: false,
    });
    const side = byName.create_inline_comment.schema.side as { safeParse: (v: unknown) => Loose };
    expect(['RIGHT', 'LEFT', undefined].map((v) => side.safeParse(v).success)).toEqual([true, true, true]);
    expect(side.safeParse('UP').success).toBe(false);
  });
});
