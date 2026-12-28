// The workflow.ts edges happy paths leave, where it runs gh: exact messages, the summary and the log.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { program } from '../lib/test-programs.ts';
import { main } from './workflow.ts';
import { attachingGh } from './test-workflow.ts';
import { GIF, app, attachEnv, event, folder, manifestFile, pull, saved, world } from './test-workflow-mutants.ts';

vi.mock('node:child_process', async () => (await import('../lib/test-programs.ts')).childProcess);

describe('main', () => {
  afterEach(() => {
    // An unset variable is deleted again: assigning undefined would set "undefined".
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  describe('check', () => {
    it('runs gh with the API, and says which call failed, from the end of what it printed', async () => {
      app({});
      program('gh', (args) => {
        if (args.includes('--paginate')) return { status: 3, stderr: `${'E'.repeat(100)}${'X'.repeat(500)}\n` };
        return args.some((a) => a.includes('/jobs')) ? '{"jobs":[]}' : JSON.stringify(pull);
      });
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
      program('gh', (args) => (args.includes('--paginate') ? { status: 1, stdout: printed } : JSON.stringify(pull)));
      const w = world(event);
      await expect(main(['check'], { env: w.env, log: () => {} })).rejects.toThrow(says);
    });

    it('takes an answer of tens of megabytes', async () => {
      app({});
      const closed = JSON.stringify({ number: 12, state: 'closed', pad: 'x'.repeat(2 * 1024 * 1024) });
      program('gh', (args) => (args.some((a) => a.includes('/jobs')) ? '{"jobs":[]}' : closed));
      const w = world(event);
      await main(['check'], { env: w.env, log: (l) => w.logs.push(l) });
      expect(w.logs).toEqual(['pr-gif: #12 is closed']);
    });
  });

  describe('attach', () => {
    it('reports every outcome in the summary, and in the log', async () => {
      const gh = attachingGh();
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
      const gh = attachingGh();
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
      attachingGh();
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
      attachingGh();
      const cwd = folder({});
      const env = { ...attachEnv, RECORD: 'true', SCENARIOS: 'e2e/gifs/a.yaml' };
      expect(await main(['attach'], { env, cwd, log: () => {} })).toBe(0);
    });

    it("attaches nothing of a scenario the manifest doesn't name, whatever GIFs the artifact holds", async () => {
      const gh = attachingGh();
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
      const gh = attachingGh();
      const cwd = folder({ 'pr-gif/sheet/sheet-after.gif': GIF });
      const env = { ...attachEnv, RECORD: 'true' };
      expect(await main(['attach'], { env, cwd, log: () => {} })).toBe(0);
      expect(gh.body()).toBe('What changes.');
    });

    it("lets a failure of gh through, but not a moved head's", async () => {
      attachingGh({ fail: true });
      const cwd = folder({
        'pr-gif/sheet/sheet-after.gif': GIF,
        'pr-gif/pr-gif.json': manifestFile(),
      });
      await expect(main(['attach'], { env: { ...attachEnv, RECORD: 'true' }, cwd, log: () => {} })).rejects.toThrow(
        /gh broke|failed/,
      );
    });

    it('fails when the description keeps no block for the GIFs it attached', async () => {
      attachingGh({ drop: true });
      const cwd = folder({
        'pr-gif/sheet/sheet-after.gif': GIF,
        'pr-gif/pr-gif.json': manifestFile(),
      });
      await expect(main(['attach'], { env: { ...attachEnv, RECORD: 'true' }, cwd, log: () => {} })).rejects.toThrow(
        "pr-gif: the description's blocks link 0 attachment(s), not the 1 attached",
      );
    });

    it('reads no artifact folder when it is not to attach what is in it', async () => {
      attachingGh();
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
      attachingGh({ link: false });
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
