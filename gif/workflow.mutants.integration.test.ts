// workflow.ts edges with real git and gh: exact messages, outputs and arguments.

import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { main, readManifest } from './workflow.ts';
import {
  GIF,
  HEAD,
  folder,
  saved,
  app,
  fakeGh,
  event,
  pull,
  world,
  attachEnv,
  stateGh,
  manifestFile,
} from './test-workflow-mutants.ts';

/** A real git checkout of `files`, committed; returns its root and the commit. */
function gitRepo(files: Record<string, string>) {
  const root = folder(files);
  const git = (...args: string[]) =>
    spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], {
      cwd: root,
      encoding: 'utf8',
    });
  git('init', '-q');
  const commit = (message: string) => {
    git('add', '-A');
    git('commit', '-q', '-m', message);
    return git('rev-parse', 'HEAD').stdout.trim();
  };
  return { root, git, commit };
}

describe('main', () => {
  afterEach(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  describe('changed', () => {
    const base = 'b'.repeat(40);
    const pr = (output: string) => ({
      GITHUB_OUTPUT: output,
      EVENT_NAME: 'pull_request',
      PR: '12',
      BASE_SHA: base,
      HEAD_SHA: HEAD,
    });

    it("asks git in the app's checkout", async () => {
      const repo = gitRepo({
        '.github/ci.json': JSON.stringify({ gif: { scenarios: 'scripts/gif-scenarios' } }),
        'README.md': 'x',
      });
      const first = repo.commit('first');
      mkdirSync(path.join(repo.root, 'scripts/gif-scenarios'), { recursive: true });
      writeFileSync(path.join(repo.root, 'scripts/gif-scenarios/new.ts'), 'x');
      const second = repo.commit('second');
      process.env.APP_ROOT = repo.root;
      const out = path.join(repo.root, '..', `out-${path.basename(repo.root)}`);
      await main(['changed'], {
        env: { ...pr(out), BASE_SHA: first, HEAD_SHA: second },
        log: () => {},
      });
      expect(readFileSync(out, 'utf8')).toBe(
        `pr=12\nscenarios=scripts/gif-scenarios/new.ts\nhead=${second}\nautomatic=true\nrecord=true\ncompare=true\n`,
      );
    });

    it('says which command failed and how, from the end of what it printed', async () => {
      const repo = gitRepo({ '.github/ci.json': JSON.stringify({ gif: { scenarios: 's' } }) });
      repo.commit('first');
      process.env.APP_ROOT = repo.root;
      await expect(main(['changed'], { env: pr(path.join(repo.root, 'o')), log: () => {} })).rejects.toThrow(
        /^pr-gif: git merge-base b{40} a{40} failed: .+/,
      );
    });
  });

  describe('check', () => {
    it('runs gh with the API, and says which call failed, from the end of what it printed', async () => {
      app({});
      fakeGh(
        `if (args.includes('--paginate')) { process.stderr.write('E'.repeat(100) + 'X'.repeat(500) + '\\n'); process.exit(3); }
         process.stdout.write(args.some((a) => a.includes('/jobs')) ? '{"jobs":[]}' : ${JSON.stringify(JSON.stringify(pull))});`,
      );
      const w = world(event);
      app({ scenarios: 'scripts/gif-scenarios' });
      await expect(main(['check'], { env: w.env, log: () => {} })).rejects.toThrow(
        new RegExp(`^pr-gif: gh api --paginate repos/o/r/pulls/12/files\\?per_page=100 failed: X{500}$`),
      );
    });

    it.each([
      ['what gh printed on stdout', ' said so \n', /failed: said so$/],
      ['nothing', '', /failed: $/],
    ])('falls back to %s', async (_, printed, says) => {
      app({ scenarios: 's' });
      fakeGh(
        `if (args.includes('--paginate')) { process.stdout.write(process.env.OUT ?? ''); process.exit(1); }
         process.stdout.write(${JSON.stringify(JSON.stringify(pull))});`,
      );
      const w = world(event);
      process.env.OUT = printed;
      await expect(main(['check'], { env: w.env, log: () => {} })).rejects.toThrow(says);
      delete process.env.OUT;
    });

    it('takes an answer of tens of megabytes', async () => {
      app({});
      fakeGh(
        `process.stdout.write(args.some((a) => a.includes('/jobs')) ? '{"jobs":[]}' : '{"number":12,"state":"closed","pad":"' + 'x'.repeat(2 * 1024 * 1024) + '"}');`,
      );
      const w = world(event);
      await main(['check'], { env: w.env, log: (l) => w.logs.push(l) });
      expect(w.logs).toEqual(['pr-gif: #12 is closed']);
    });
  });

  describe('record', () => {
    const env = { PR: '7', SCENARIOS: 'a.ts' };

    it("takes the checkout's own commit when no head is given", async () => {
      const repo = gitRepo({ '.github/ci.json': '{}' });
      const commit = repo.commit('first');
      process.env.APP_ROOT = repo.root;
      await main(['record'], { env, run: () => 0, log: () => {} });
      expect(readManifest(readFileSync(path.join(repo.root, 'pr-gif', 'pr-gif.json'))).head).toBe(commit);
    });
  });

  describe('attach', () => {
    it('reports every outcome in the summary, and in the log', async () => {
      const gh = stateGh();
      const cwd = folder({
        'pr-gif/sheet/sheet-after.gif': GIF,
        'pr-gif/pr-gif.json': manifestFile({ recorded: ['sheet', 'lost'], failed: ['broken'] }),
      });
      const summary = path.join(cwd, 'summary.md');
      const logs: string[] = [];
      const code = await main(['attach'], {
        env: { ...attachEnv, RECORD: 'true', GITHUB_STEP_SUMMARY: summary },
        cwd,
        log: (l) => logs.push(l),
      });
      expect(code).toBe(1);
      expect(readFileSync(summary, 'utf8')).toBe(
        'Attached the GIFs of `sheet` to [#12](https://github.com/o/r/pull/12).\n' +
          'Not updated, as recording failed: `broken`, `lost`.\n',
      );
      expect(logs.at(-1)).toBe('pr-gif: not updated, as recording failed: broken, lost');
      expect(gh.body()).toContain('<!-- pr-gif:sheet -->');
    });

    it('says only what failed, when nothing was recorded', async () => {
      const gh = stateGh();
      const cwd = folder({});
      const summary = path.join(cwd, 'summary.md');
      const logs: string[] = [];
      const env = {
        ...attachEnv,
        RECORD: 'true',
        SCENARIOS: 'sheet',
        GITHUB_STEP_SUMMARY: summary,
      };
      expect(await main(['attach'], { env, cwd, log: (l) => logs.push(l) })).toBe(1);
      expect(readFileSync(summary, 'utf8')).toBe('Not updated, as recording failed: `sheet`.\n');
      expect(logs).toContain('pr-gif: the recording left no pr-gif.json: nothing to attach');
      expect(logs.some((l) => l.includes('the description links'))).toBe(false);
      expect(gh.body()).toBe('What changes.');
    });

    it('says the blocks are up to date when nothing was recorded or failed, and logs nothing about a recording', async () => {
      stateGh();
      const cwd = folder({});
      const summary = path.join(cwd, 'summary.md');
      const logs: string[] = [];
      const env = { ...attachEnv, RECORD: 'false', GITHUB_STEP_SUMMARY: summary };
      expect(await main(['attach'], { env, cwd, log: (l) => logs.push(l) })).toBe(0);
      expect(readFileSync(summary, 'utf8')).toBe(
        "Brought [#12](https://github.com/o/r/pull/12)'s GIF blocks up to date.\n",
      );
      expect(logs.some((l) => l.includes('left no pr-gif.json'))).toBe(false);
      expect(logs.some((l) => l.includes('the description links'))).toBe(false);
    });

    it('marks no scenario that is not a plain name as not updated', async () => {
      stateGh();
      const cwd = folder({});
      const env = { ...attachEnv, RECORD: 'true', SCENARIOS: 'e2e/gifs/a.yaml' };
      expect(await main(['attach'], { env, cwd, log: () => {} })).toBe(0);
    });

    it("attaches nothing of a scenario the manifest doesn't name, whatever GIFs the artifact holds", async () => {
      const gh = stateGh();
      const cwd = folder({
        'pr-gif/sheet/sheet-after.gif': GIF,
        'pr-gif/other/other-after.gif': GIF,
        'pr-gif/pr-gif.json': manifestFile(),
      });
      await main(['attach'], { env: { ...attachEnv, RECORD: 'true' }, cwd, log: () => {} });
      expect(gh.body()).toContain('<!-- pr-gif:sheet -->');
      expect(gh.body()).not.toContain('other');
    });

    it('attaches nothing without a manifest, though the artifact holds GIFs', async () => {
      const gh = stateGh();
      const cwd = folder({ 'pr-gif/sheet/sheet-after.gif': GIF });
      const env = { ...attachEnv, RECORD: 'true' };
      expect(await main(['attach'], { env, cwd, log: () => {} })).toBe(0);
      expect(gh.body()).toBe('What changes.');
    });

    it("lets a failure of gh through, but not a moved head's", async () => {
      stateGh({ fail: true });
      const cwd = folder({
        'pr-gif/sheet/sheet-after.gif': GIF,
        'pr-gif/pr-gif.json': manifestFile(),
      });
      await expect(main(['attach'], { env: { ...attachEnv, RECORD: 'true' }, cwd, log: () => {} })).rejects.toThrow(
        /gh broke|failed/,
      );
    });

    it('fails when the description keeps no block for the GIFs it attached', async () => {
      stateGh({ drop: true });
      const cwd = folder({
        'pr-gif/sheet/sheet-after.gif': GIF,
        'pr-gif/pr-gif.json': manifestFile(),
      });
      await expect(main(['attach'], { env: { ...attachEnv, RECORD: 'true' }, cwd, log: () => {} })).rejects.toThrow(
        "pr-gif: the description's blocks link 0 attachment(s), not the 1 attached",
      );
    });

    it('reads no artifact folder when it is not to attach what is in it', async () => {
      stateGh();
      const bad = { 'pr-gif/bad name/x-after.gif': GIF };
      const run = (cwd: string, env: Record<string, string>) =>
        main(['attach'], { env: { ...attachEnv, ...env }, cwd, log: () => {} });
      // Not recording, whatever the folder holds, or recording with no manifest to say what is in it.
      expect(await run(folder(bad), { RECORD: 'false' })).toBe(0);
      expect(await run(folder(bad), { RECORD: 'true' })).toBe(0);
      expect(
        await run(folder({ ...bad, 'pr-gif/pr-gif.json': manifestFile({ recorded: [] }) }), {
          RECORD: 'false',
        }),
      ).toBe(0);
    });

    it('checks that the description links each GIF attached', async () => {
      stateGh({ link: false });
      const cwd = folder({
        'pr-gif/sheet/sheet-after.gif': GIF,
        'pr-gif/pr-gif.json': manifestFile(),
      });
      await expect(main(['attach'], { env: { ...attachEnv, RECORD: 'true' }, cwd, log: () => {} })).rejects.toThrow(
        /./,
      );
    });
  });
});
