import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { gitIn } from '../comment-only/git.ts';
import { emptyClone } from './earlier.ts';

describe('emptyClone', () => {
  it('fetches two commits by name and reads what differs', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'earlier-origin-'));
    const git = gitIn(root);
    git(['init', '-q']);
    git(['config', 'uploadpack.allowAnySHA1InWant', 'true']);
    git(['config', 'uploadpack.allowFilter', 'true']);
    const commit = (text: string) => {
      writeFileSync(path.join(root, 'a.txt'), text);
      git(['add', 'a.txt']);
      git(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', text]);
      return git(['rev-parse', 'HEAD']).trim();
    };
    const [one, two] = [commit('one'), commit('two')];
    const clone = emptyClone(`file://${root}`);
    clone(['fetch', '-q', '--depth=1', '--filter=blob:none', 'origin', one, two]);
    expect(clone(['diff', '--name-only', '-z', one, two])).toBe('a.txt\0');
    expect(clone(['show', `${one}:a.txt`])).toBe('one');
  });
});
