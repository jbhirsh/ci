import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { blobSha } from './plan.ts';

describe('sameBytes and blobSha', () => {
  it("names a file's content as git does", () => {
    const bytes = Buffer.from('name: hello\n');
    const git = execFileSync('git', ['hash-object', '--stdin'], { input: bytes, encoding: 'utf8' });
    expect(blobSha(bytes)).toBe(git.trim());
  });
});
