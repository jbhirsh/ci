// What the unit and integration tests of settings share.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { CI_ROOT } from '../sync/manifest.ts';

export const SOURCE = 'sync/claude/settings.json';

export const text = (file: string) => readFileSync(path.join(CI_ROOT, file), 'utf8');

export const settings = JSON.parse(text(SOURCE)) as {
  hooks: {
    PreToolUse: { matcher: string; hooks: { type: string; command: string }[] }[];
    PostToolUse: { matcher: string; hooks: { type: string; command: string }[] }[];
  };
};

export const [entry, artifactEntry] = settings.hooks.PreToolUse;
