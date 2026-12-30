import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { Json } from '../lib/test-json.ts';

const clone = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const shared = JSON.parse(readFileSync(join(clone, 'sync/claude/settings.json'), 'utf8')) as Json;
const home = () => mkdtempSync(join(tmpdir(), 'home-'));
const read = (h: string) => JSON.parse(readFileSync(join(h, '.claude/settings.json'), 'utf8')) as Json;
const link = (h: string) => readlinkSync(join(h, '.claude/rules/jbhirsh-ci.md'));

describe('setup', () => {
  it('runs as a command', () => {
    const h = home();
    execFileSync(process.execPath, [join(clone, 'claude-rules/setup.ts'), '--cloud'], {
      env: { ...process.env, HOME: h },
    });
    expect(link(h)).toBe(join(clone, 'claude-rules/CLAUDE.md'));
    expect(read(h).hooks).toEqual(shared.hooks);
  });
});
