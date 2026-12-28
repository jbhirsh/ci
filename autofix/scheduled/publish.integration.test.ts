import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { fakeFetch } from '../../review/fakeFetch.ts';
import { main } from './publish.ts';
import { API, PATCH, env, dir, LABELS } from './test-publish.ts';

describe('main', () => {
  it('runs git in the app root when given none', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'pub-git-'));
    const origin = path.join(tmp, 'origin.git');
    const app = path.join(tmp, 'app');
    const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' });
    git(tmp, 'init', '-q', '--bare', origin);
    git(tmp, 'init', '-q', '-b', 'main', app);
    execFileSync('mkdir', ['-p', path.join(app, 'api')]);
    writeFileSync(path.join(app, 'api', '_instagram.ts'), 'a\n');
    git(app, 'add', 'api/_instagram.ts');
    git(app, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'a');
    git(app, 'remote', 'add', 'origin', origin);
    const fetchImpl = fakeFetch({
      [`GET ${LABELS}`]: [200, []],
      [`POST ${API}/repos/jbhirsh/app/labels`]: [201, {}],
      [`POST ${API}/repos/jbhirsh/app/pulls`]: [201, { number: 9, html_url: 'https://p/9' }],
      [`POST ${API}/repos/jbhirsh/app/issues/9/labels`]: [200, []],
    });
    const d = dir({ 'fix.patch': PATCH, 'pr.md': '# Fix it' });
    const out = await main('publish', env({ DIR: d, ALLOWED: 'api/**' }), {
      fetchImpl,
      root: app,
    });
    expect(out).toMatchObject({ url: 'https://p/9', kind: 'pr' });
    expect(git(origin, 'show', 'autofix/instagram-77:api/_instagram.ts')).toBe('b\n');
  });
});
