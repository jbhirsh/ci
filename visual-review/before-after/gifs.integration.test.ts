import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { renderedBody } from './gifs.ts';

describe('renderedBody', () => {
  it('asks gh for the rendered description, and reads none as empty', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'gh-'));
    writeFileSync(
      path.join(dir, 'gh'),
      '#!/bin/sh\nif [ "$4" = none ]; then echo "{}"; else echo "{\\"body_html\\":\\"$*\\"}"; fi\n',
    );
    chmodSync(path.join(dir, 'gh'), 0o755);
    vi.stubEnv('PATH', `${dir}:${process.env.PATH}`);
    expect(renderedBody('repos/o/r/pulls/7')).toBe('api -H Accept: application/vnd.github.full+json repos/o/r/pulls/7');
    expect(renderedBody('none')).toBe('');
    vi.unstubAllEnvs();
  });
});

describe('what a GIF is read with', () => {
  it('reads a rendered description of many megabytes', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'gh-'));
    writeFileSync(
      path.join(dir, 'gh'),
      "#!/bin/sh\nprintf '{\"body_html\":\"'\nhead -c 2000000 /dev/zero | tr '\\0' a\nprintf '\"}'\n",
    );
    chmodSync(path.join(dir, 'gh'), 0o755);
    vi.stubEnv('PATH', `${dir}:${process.env.PATH}`);
    expect(renderedBody('repos/o/r/pulls/7')).toHaveLength(2_000_000);
    vi.unstubAllEnvs();
  });
});
