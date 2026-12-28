// The repositories publish.ts's tests push GIFs between.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { copyInto } from '../lib/test-copy.ts';

/** Never the hooks' GIT_* variables: they'd point these at another repository. */
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
const raw = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', env }).trim();

/**
 * A repository (`app`) with a bare one beside it as its origin, and a picture. `raw` runs git. `land`
 * puts a commit of these files on a branch of origin, as someone else's push would.
 */
export function repos() {
  const dir = mkdtempSync(path.join(tmpdir(), 'gif-publish-'));
  copyInto(dir, 'origin and app', (made) => {
    raw('init', '-q', '--template=', '--bare', path.join(made, 'origin.git'));
    raw('init', '-q', '--template=', path.join(made, 'app'));
    for (const [k, v] of [
      ['user.name', 'Test'],
      ['user.email', 'test@example.com'],
      ['commit.gpgsign', 'false'],
      ['remote.origin.url', '../origin.git'],
      ['remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*'],
    ]) {
      raw('-C', path.join(made, 'app'), 'config', k, v);
    }
  });
  const origin = path.join(dir, 'origin.git');
  const gif = path.join(dir, 'a.gif');
  writeFileSync(gif, 'GIF89a');
  const land = (branch: string, files: string[], parent = false) => {
    const input = [
      `commit refs/heads/${branch}`,
      'committer Else <else@example.com> 0 +0000',
      'data 4\nelse',
      ...(parent ? [`from refs/heads/${branch}^0`] : []),
      ...files.map((file) => `M 100644 inline ${file}\ndata 6\nGIF89a`),
      '',
    ].join('\n');
    execFileSync('git', ['-C', origin, 'fast-import', '--quiet'], { env, input });
  };
  return { origin, app: path.join(dir, 'app'), gif, raw, land };
}
