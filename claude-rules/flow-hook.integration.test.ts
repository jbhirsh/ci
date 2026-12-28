import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { realDeps, realStop } from './flow-hook.ts';
import { approve } from './flow.ts';

describe('the real dependencies', () => {
  const dir = mkdtempSync(join(tmpdir(), 'flowhook-'));
  const bin = join(dir, 'bin');
  const old = { path: process.env.PATH, flow: process.env.FLOW_DIR };
  const fakeGh = (answer: unknown) => {
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(dir, 'answer.json'), JSON.stringify(answer));
    writeFileSync(join(bin, 'gh'), `#!/bin/sh\necho "$@" >> "${dir}/calls"\ncat "${dir}/answer.json"\n`);
    chmodSync(join(bin, 'gh'), 0o755);
  };
  beforeEach(() => {
    process.env.PATH = `${bin}:${old.path}`;
    process.env.FLOW_DIR = join(dir, 'flow');
  });
  afterEach(() => {
    process.env.PATH = old.path;
    process.env.FLOW_DIR = old.flow;
  });

  it('reads files, and an issue and its comments through gh', () => {
    writeFileSync(join(dir, 'f.md'), 'text');
    expect(realDeps.read(join(dir, 'f.md'))).toBe('text');
    expect(realDeps.read(join(dir, 'missing'))).toBeNull();
    fakeGh({ body: 'b' });
    expect(realDeps.issue('o/r', 3)).toBe('b');
    fakeGh({ body: null });
    expect(realDeps.issue('o/r', 3)).toBe('');
    expect(realDeps.live('repos/o/r/issues/3')).toBe('');
    fakeGh({ body: 'live' });
    expect(realDeps.live('repos/o/r/issues/comments/3')).toBe('live');
    fakeGh({ body: 'b', pull_request: {} });
    expect(realDeps.live('repos/o/r/issues/3')).toBeNull();
    fakeGh([{ body: 'c1' }, { body: 'c2' }]);
    expect(realDeps.comments('o/r', 3)).toEqual(['c1', 'c2']);
    fakeGh('not an object');
    expect(realDeps.comments('o/r', 3)).toBeNull();
    writeFileSync(join(bin, 'gh'), '#!/bin/sh\nexit 1\n');
    expect(realDeps.issue('o/r', 3)).toBeNull();
    expect(realDeps.comments('o/r', 3)).toBeNull();
    expect(realDeps.live('repos/o/r/issues/3')).toBeNull();
    expect(realStop.hasPr('o/r', '7')).toBeNull();
  });

  it('knows its flow, approval, open PR and tries from disk and gh', () => {
    expect(realStop.active()).toBeNull();
    mkdirSync(join(dir, 'flow'), { recursive: true });
    writeFileSync(join(dir, 'flow', 'active.json'), '{"repo":"o/r","issue":"7"}');
    expect(realStop.active()).toEqual({ repo: 'o/r', issue: '7' });
    expect(realStop.approved('o/r', '7')).toBe(false);
    approve('o/r', '7', 'cmsg', join(dir, 'flow'));
    expect(realStop.approved('o/r', '7')).toBe(true);
    fakeGh([{ body: 'Part of #7' }, { body: null }]);
    expect(realStop.hasPr('o/r', '7')).toBe(true);
    fakeGh([{ body: 'Part of jbhirsh/ci#7' }]);
    expect(realStop.hasPr('o/r', '7')).toBe(true);
    expect(realStop.hasPr('o/r', '70')).toBe(false);
    fakeGh([{ body: 'Part of #7' }, { body: null }]);
    expect(realStop.hasPr('o/r', '8')).toBe(false);
    expect(realStop.tries('sess')).toBe(0);
    realStop.setTries('sess', 3);
    expect(realStop.tries('sess')).toBe(3);
  });
});
