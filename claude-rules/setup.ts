/**
 * Links the shared rules and hooks for Claude sessions on this machine, from this clone.
 *
 *     node claude-rules/setup.ts            # the rules, as on your own computer
 *     node claude-rules/setup.ts --cloud    # and the hooks and auto mode, as a cloud session needs
 *
 * A cloud session can start outside a repo, where no repo's `.claude/settings.json` loads. So
 * `--cloud` puts the synced hooks in the user's own settings too. It keeps the other hooks and
 * settings there. Anything it can't do throws, so the setup script fails where someone sees it.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMain } from '../lib/entry.ts';

const CLONE = dirname(dirname(fileURLToPath(import.meta.url)));

/** Every hook command of ours finds the clone through this link, which also marks it as ours. */
const LINK = 'jbhirsh-ci.md';

/** What a new cloud session's auto mode may do without asking: force-push branches, never main. */
export const AUTO_MODE = {
  allow: [
    '$defaults',
    'The user allows force-pushing (--force-with-lease or --force) to any of their branches except main or master, claude/* included.',
    "That allowance never covers main or master, deleting a remote branch, or another owner's repository.",
  ],
};

interface Group {
  matcher?: string;
  hooks: { command?: string; [key: string]: unknown }[];
}

export interface Settings {
  hooks?: Record<string, Group[]>;
  [key: string]: unknown;
}

/** A group without our hooks. One left empty goes; another command in it stays. */
function theirs(group: Group): Group[] {
  const hooks = group.hooks.filter((h) => !h.command?.includes(LINK));
  return hooks.length ? [{ ...group, hooks }] : [];
}

/** `current` with `shared`'s hooks in place of any earlier copy of them. */
export function withHooks(current: Settings, shared: Settings): Settings {
  const hooks = { ...current.hooks };
  for (const event of new Set([...Object.keys(hooks), ...Object.keys(shared.hooks ?? {})])) {
    hooks[event] = [...(hooks[event] ?? []).flatMap(theirs), ...(shared.hooks?.[event] ?? [])];
  }
  return { ...current, hooks };
}

export function setup({ home = homedir(), clone = CLONE, cloud = false } = {}): void {
  const rules = join(clone, 'claude-rules', 'CLAUDE.md');
  if (!existsSync(rules)) throw new Error(`No shared rules at ${rules}: clone jbhirsh/ci again.`);
  const link = join(home, '.claude', 'rules', LINK);
  mkdirSync(dirname(link), { recursive: true });
  rmSync(link, { force: true });
  symlinkSync(rules, link);
  if (!cloud) return;

  const shared = JSON.parse(readFileSync(join(clone, 'sync', 'claude', 'settings.json'), 'utf8')) as Settings;
  const file = join(home, '.claude', 'settings.json');
  const current = (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { autoMode: AUTO_MODE }) as Settings;
  writeFileSync(file, JSON.stringify(withHooks(current, shared), null, 2) + '\n');
}

if (isMain(import.meta.url)) setup({ cloud: process.argv.includes('--cloud') });
