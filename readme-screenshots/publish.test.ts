import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { importOnly, runAsScript } from '../lib/test-script.ts';
import { changedFiles, main, plan, prBody } from './publish.ts';
import type { Run } from './publish.ts';

const BASE = 'a'.repeat(40);
const HEAD = 'b'.repeat(40);

describe('changedFiles', () => {
  it('reads the space-separated names', () => {
    expect(changedFiles(' map.png  explore.png ')).toEqual(['map.png', 'explore.png']);
    expect(changedFiles(undefined)).toEqual([]);
  });

  it('refuses anything but a PNG name', () => {
    expect(() => changedFiles('map.png ../../etc/passwd')).toThrow(
      'not a screenshot name: ../../etc/passwd',
    );
  });
});

describe('plan', () => {
  it('publishes changed shots, whatever is open', () => {
    expect(plan({ capture: true, files: ['a.png'], open: '' })).toBe('publish');
    expect(plan({ capture: true, files: ['a.png'], open: '4' })).toBe('publish');
  });

  it('closes an open PR when a capture found nothing, and updates it when none ran', () => {
    expect(plan({ capture: true, files: [], open: '4' })).toBe('close');
    expect(plan({ capture: false, files: [], open: '4' })).toBe('update');
  });

  it('does nothing with no open PR and nothing new', () => {
    expect(plan({ capture: true, files: [], open: '' })).toBe('none');
    expect(plan({ capture: false, files: [], open: '' })).toBe('none');
  });
});

describe('prBody', () => {
  const makeBody = () =>
    prBody({
      repo: 'o/r',
      dir: 'docs/screenshots',
      base: BASE,
      head: HEAD,
      files: ['map.png', 'explore.png'],
      source: 'a local production build',
      runUrl: 'https://run/7',
    });

  it('shows each replaced screenshot before and after, linked by commit', () => {
    const body = makeBody();
    expect(body).toContain(
      `| \`map.png\` | <img src="https://raw.githubusercontent.com/o/r/${BASE}/docs/screenshots/map.png" width="300"> | <img src="https://raw.githubusercontent.com/o/r/${HEAD}/docs/screenshots/map.png" width="300"> |`,
    );
    expect(body).toContain('`explore.png`');
  });

  it('says where they came from and follows the PR template', () => {
    const body = makeBody();
    expect(body).toMatch(
      /^## Goal\n\nThe README's screenshots no longer matched the app at aaaaaaa, so they were taken again from a local production build \(\[run\]\(https:\/\/run\/7\)\)\. Only screenshots where over 0\.5% of the pixels changed are replaced\./,
    );
    expect(body).toContain('## Goal');
    expect(body).toContain('## Changes');
    expect(body).not.toContain('No visible UI change');
    expect(body).toContain('## Checklist');
    const at = (h: string) => body.indexOf(h);
    expect(at('## Goal')).toBeLessThan(at('## Changes'));
    expect(at('## Changes')).toBeLessThan(at('| Screenshot |'));
    expect(at('| Screenshot |')).toBeLessThan(at('## Checklist'));
  });

  it('names the base at seven characters and the share of pixels as a percentage', () => {
    expect(makeBody()).toContain('at aaaaaaa, so they were');
    expect(makeBody()).toContain('where over 0.5% of the pixels changed are replaced.');
  });

  it('names the PR they came from, and leaves out a run there is none of', () => {
    const local = prBody({
      repo: 'o/r',
      dir: 'd',
      base: BASE,
      head: HEAD,
      files: ['x.png'],
      source: 'the E2E shots',
      sourcePr: '190',
    });
    expect(local).toContain('taken again from the E2E shots, for #190. Only');
    expect(local).not.toContain('[run]');
  });
});

/**
 * A fake git and gh: answers `pr list` with `open` (then, after a create,
 * with 12), `rev-parse` with BASE then HEAD; records every call.
 */
function fake({
  open = '',
  fail,
}: { open?: string; fail?: { when: RegExp; message: string } } = {}) {
  const calls = [] as { command: string; args: string[]; input?: string }[];
  let revs = 0;
  let created = false;
  const run: Run = (command, args, input) => {
    calls.push({ command, args, input });
    const line = `${command} ${args.join(' ')}`;
    if (fail && fail.when.test(line)) throw new Error(`Command failed: ${line}\n${fail.message}`);
    if (args[0] === 'pr' && args[1] === 'list') return created ? '12\n' : `${open}\n`;
    if (args[0] === 'pr' && args[1] === 'create') created = true;
    if (args[0] === 'rev-parse') return `${revs++ === 0 ? BASE : HEAD}\n`;
    return '';
  };
  return { run, calls };
}

function app() {
  const root = mkdtempSync(path.join(tmpdir(), 'publish-'));
  mkdirSync(path.join(root, 'docs', 'screenshots'), { recursive: true });
  const shots = mkdtempSync(path.join(tmpdir(), 'shots-'));
  writeFileSync(path.join(shots, 'map.png'), 'new map');
  return { root, shots };
}

const env = { GITHUB_REPOSITORY: 'o/r', CAPTURE: 'true', RUN_URL: 'https://run/1' };

describe('main', () => {
  it('commits the changed shots on a fresh branch, opens the PR and turns on auto-merge', () => {
    const { root, shots } = app();
    const { run, calls } = fake();
    expect(main({ ...env, CHANGED: 'map.png', SHOTS: shots }, run, root)).toBe(
      'Opened #12 with map.png.',
    );
    expect(readFileSync(path.join(root, 'docs/screenshots/map.png'), 'utf8')).toBe('new map');
    const lines = calls.map((c) => `${c.command} ${c.args.join(' ')}`);
    expect(lines).toContain('git switch -C bot/readme-screenshots');
    expect(lines).toContain('git add -- docs/screenshots/map.png');
    expect(lines).toContain('git push --force origin bot/readme-screenshots');
    expect(lines.find((l) => l.startsWith('git -c user.name=github-actions[bot]'))).toContain(
      'commit -q -m Refresh the README screenshots -m The app',
    );
    const create = calls.find((c) => c.args[1] === 'create');
    expect(create?.args).toEqual(
      expect.arrayContaining(['--base', 'main', '--head', 'bot/readme-screenshots']),
    );
    expect(create?.input).toContain(`/o/r/${HEAD}/docs/screenshots/map.png`);
    expect(create?.input).toContain(`/o/r/${BASE}/docs/screenshots/map.png`);
    expect(lines.at(-1)).toBe('gh pr merge 12 --repo o/r --auto --squash');
  });

  it('rewrites the open PR rather than opening another', () => {
    const { root, shots } = app();
    const { run, calls } = fake({ open: '4' });
    expect(main({ ...env, CHANGED: 'map.png', SHOTS: shots, SOURCE_PR: '9' }, run, root)).toBe(
      'Updated #4 with map.png.',
    );
    const edit = calls.find((c) => c.args[1] === 'edit');
    expect(edit?.args).toEqual(['pr', 'edit', '4', '--repo', 'o/r', '--body-file', '-']);
    expect(edit?.input).toContain(', for #9');
    expect(calls.some((c) => c.args[1] === 'create')).toBe(false);
  });

  it('needs the folder of shots to publish', () => {
    expect(() => main({ ...env, CHANGED: 'map.png' }, fake().run, app().root)).toThrow('SHOTS');
  });

  it('closes a stale PR, deleting its branch', () => {
    const { run, calls } = fake({ open: '4' });
    expect(main(env, run, app().root)).toBe('Closed #4: its screenshots are out of date.');
    expect(calls.at(-1)?.args.slice(0, 5)).toEqual(['pr', 'close', '4', '--repo', 'o/r']);
    expect(calls.at(-1)?.args).toContain('--delete-branch');
  });

  it('brings an open PR up to date when nothing was taken, already being so is fine', () => {
    const { run, calls } = fake({ open: '4' });
    expect(main({ ...env, CAPTURE: 'false' }, run, app().root)).toBe(
      'Brought #4 up to date with main.',
    );
    expect(calls.at(-1)?.args).toEqual(['pr', 'update-branch', '4', '--repo', 'o/r', '--rebase']);
    expect(
      main(
        { ...env, CAPTURE: 'false' },
        fake({ open: '4', fail: { when: /update-branch/, message: 'Already up-to-date' } }).run,
        app().root,
      ),
    ).toBe('Brought #4 up to date with main.');
  });

  it('fails when bringing it up to date fails otherwise', () => {
    expect(() =>
      main(
        { ...env, CAPTURE: 'false' },
        fake({ open: '4', fail: { when: /update-branch/, message: 'no permission' } }).run,
        app().root,
      ),
    ).toThrow('no permission');
  });

  it('does nothing with no open PR and nothing new', () => {
    const { run, calls } = fake();
    expect(main(env, run, app().root)).toBe('No open bot PR and nothing to replace.');
    expect(calls).toHaveLength(1);
  });
});

describe('main, on what it writes where', () => {
  it('names the base by its first seven characters in the commit, and the run and the PR in the description', () => {
    const { root, shots } = app();
    const { run, calls } = fake();
    main({ ...env, CHANGED: 'map.png', SHOTS: shots, SOURCE_PR: '9' }, run, root);
    const commit = calls.find((c) => c.args.includes('commit'));
    const message = commit?.args.at(-1) ?? '';
    expect(message).toContain(`changed at ${BASE.slice(0, 7)}, so the README's screenshots`);
    expect(message).not.toContain(BASE.slice(0, 8));
    expect(message).toContain(', for #9; these changed visibly: map.png.');
    const create = calls.find((c) => c.args[1] === 'create');
    expect(create?.input).toContain('([run](https://run/1))');
    expect(create?.input).toContain(', for #9');
  });

  it('leaves out the run and the PR when there are none, and says nothing of them', () => {
    const { root, shots } = app();
    const { run, calls } = fake();
    main(
      {
        GITHUB_REPOSITORY: 'o/r',
        CAPTURE: 'true',
        CHANGED: 'map.png',
        SHOTS: shots,
        RUN_URL: '',
        SOURCE_PR: '',
      },
      run,
      root,
    );
    const body = calls.find((c) => c.args[1] === 'create')?.input ?? '';
    expect(body).not.toContain('[run]');
    expect(body).not.toMatch(/undefined|true|false| for #/);
  });
});

describe('publish.ts, run in this process', () => {
  const script = fileURLToPath(new URL('./publish.ts', import.meta.url));

  /** A folder with fake git and gh first on PATH, logging every call and what it read. */
  function fakeTools() {
    const bin = mkdtempSync(path.join(tmpdir(), 'bin-'));
    const log = path.join(bin, 'calls.log');
    const body = path.join(bin, 'body.txt');
    const sh = (name: string, text: string) => {
      writeFileSync(path.join(bin, name), `#!/bin/sh\n${text}\n`);
      chmodSync(path.join(bin, name), 0o755);
    };
    sh('git', `echo "git $@ in $PWD" >> '${log}'\ncase "$1" in rev-parse) echo ${BASE};; esac`);
    sh(
      'gh',
      `echo "gh $@ in $PWD" >> '${log}'
case "$2" in
  list) if grep -q 'gh pr create' '${log}'; then echo 12; fi;;
  create) cat > '${body}';;
esac`,
    );
    return { bin, log, body };
  }

  it('asks nothing of git and gh but whether a PR is open, when nothing was taken and none is', async () => {
    const { bin, log } = fakeTools();
    const root = app().root;
    const out = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const code = await runAsScript(script, [], {
        PATH: `${bin}:${process.env.PATH}`,
        APP_ROOT: root,
        GITHUB_REPOSITORY: 'o/r',
        CAPTURE: 'true',
      });
      expect(code).toBe(0);
      expect(out).toHaveBeenCalledWith('No open bot PR and nothing to replace.');
    } finally {
      out.mockRestore();
    }
    expect(readFileSync(log, 'utf8').trim().split('\n')).toEqual([
      expect.stringMatching(new RegExp(`^gh pr list .* in ${root}$`)),
    ]);
  });

  it('runs git and gh in the app’s checkout, hands gh the description on its input, and says what it did', async () => {
    const { bin, log, body } = fakeTools();
    const { root, shots } = app();
    const out = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await runAsScript(script, [], {
        PATH: `${bin}:${process.env.PATH}`,
        APP_ROOT: root,
        GITHUB_REPOSITORY: 'o/r',
        CAPTURE: 'true',
        CHANGED: 'map.png',
        SHOTS: shots,
      });
      expect(out).toHaveBeenCalledWith('Opened #12 with map.png.');
    } finally {
      out.mockRestore();
    }
    const calls = readFileSync(log, 'utf8').trim().split('\n');
    expect(calls.every((c) => c.endsWith(` in ${root}`))).toBe(true);
    expect(calls.at(-1)).toMatch(/^gh pr merge 12 --repo o\/r --auto --squash in /);
    expect(readFileSync(body, 'utf8')).toContain('## Goal');
  });
});

describe('importing readme-screenshots/publish.ts', () => {
  it('opens no PR and prints nothing', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await importOnly(path.join(import.meta.dirname, 'publish.ts'));
      expect(log).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });
});
