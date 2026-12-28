import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { main, writeManifest } from './workflow.ts';
import { recordedLine, withBlock } from './publish.ts';
import { GIF, folder, saved, fakeGh, dropping, head } from './test-workflow.ts';

describe('main', () => {
  afterEach(() => {
    // An unset variable is deleted again: assigning undefined would set "undefined".
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  it("attaches the artifact's GIFs, fetching none of their links, and says so in the summary", async () => {
    const gh = fakeGh('2.103.3');
    const cwd = folder({
      'pr-gif/sheet/sheet-after.gif': GIF,
      'pr-gif/sheet/sheet-before.gif': GIF,
    });
    const summary = path.join(cwd, 'summary.md');
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('no network in tests'));
    const logs: string[] = [];
    const env = {
      PR: '12',
      GH_TOKEN: 'token',
      GITHUB_REPOSITORY: 'o/r',
      GITHUB_STEP_SUMMARY: summary,
    };
    try {
      expect(await main(['attach'], { env, cwd, log: (l) => logs.push(l) })).toBe(0);
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      fetch.mockRestore();
    }
    expect(gh.body()).toContain('![GIF: sheet before](https://github.com/user-attachments/assets/id-');
    expect(gh.body()).not.toContain('](./');
    expect(logs).toEqual([
      "pr-gif: attached 2 GIFs to #12's description",
      'pr-gif: the description links every attached GIF: https://github.com/o/r/pull/12',
    ]);
    expect(readFileSync(summary, 'utf8')).toBe(
      'Attached the GIFs of `sheet` to [#12](https://github.com/o/r/pull/12).\n',
    );
  });

  it("attaches an automatic run's GIFs at its commit, marks what failed, drops what the PR no longer changes", async () => {
    const gh = fakeGh('2.103.3');
    const runUrl = 'https://github.com/o/r/actions/runs/5';
    const old = (sha: string) => `${recordedLine(sha, { automatic: true })}\n\n| old |`;
    gh.setBody(
      withBlock(
        withBlock(
          withBlock(withBlock('What changes.', 'sheet', old('1'.repeat(40))), 'broken', old('1'.repeat(40))),
          'gone',
          old('1'.repeat(40)),
        ),
        'manual',
        `${recordedLine('2'.repeat(40))}\n\n| by hand |`,
      ),
    );
    const cwd = folder({
      'pr-gif/sheet/sheet-after.gif': GIF,
      'pr-gif/new/new-after.gif': GIF,
      'pr-gif/new/new-before.gif': GIF,
      'pr-gif/stray/stray-after.gif': GIF,
      'pr-gif/pr-gif.json': writeManifest({
        pr: 12,
        head,
        automatic: true,
        recorded: ['sheet', 'new'],
        failed: ['broken'],
      }),
    });
    const logs: string[] = [];
    const env = {
      PR: '12',
      GH_TOKEN: 'token',
      GITHUB_REPOSITORY: 'o/r',
      AUTOMATIC: 'true',
      RECORD: 'true',
      HEAD_SHA: head,
      RUN_URL: runUrl,
      SCENARIOS: 'sheet,new,broken',
    };
    expect(await main(['attach'], { env, cwd, log: (l) => logs.push(l) })).toBe(1);
    const body = gh.body();
    expect(body).toContain(
      "<!-- pr-gif:sheet -->\nRecorded automatically at `aaaaaaa`. No before: main couldn't play this scenario.\n\n| Scenario |",
    );
    expect(body).toContain('<!-- pr-gif:new -->\nRecorded automatically at `aaaaaaa`.\n\n');
    expect(body).toContain(
      `<!-- pr-gif:broken -->\n**Not updated for \`aaaaaaa\`: recording failed ([run](${runUrl})).** Recorded automatically at \`1111111\`.`,
    );
    expect(body).not.toContain('pr-gif:gone');
    expect(body).not.toContain('stray');
    expect(body).toContain('| by hand |');
    expect(body).not.toContain('](./');
    expect(logs.at(-1)).toBe('pr-gif: not updated, as recording failed: broken');
  });

  const auto = withBlock('Intro', 'gone', `${recordedLine(head, { automatic: true })}\n\n| t |`);
  it('only drops when nothing was recorded', async () => {
    const gh = fakeGh('2.103.3');
    gh.setBody(auto);
    expect(await main(['attach'], { env: dropping, cwd: folder({}), log: () => {} })).toBe(0);
    expect(gh.body()).toBe('Intro');
  });

  it('stops for a moved head', async () => {
    const gh = fakeGh('2.103.3');
    const logs: string[] = [];
    gh.setBody(auto);
    gh.setHead('b'.repeat(40));
    expect(await main(['attach'], { env: dropping, cwd: folder({}), log: (l) => logs.push(l) })).toBe(0);
    expect(gh.body()).toBe(auto);
    expect(logs.at(-1)).toMatch(/head moved on to bbbbbbb from aaaaaaa/);
  });

  it('marks the changed scenarios not updated when the recording left nothing, dropping none', async () => {
    const gh = fakeGh('2.103.3');
    const block = `${recordedLine('1'.repeat(40), { automatic: true })}\n\n| t |`;
    gh.setBody(withBlock(withBlock('', 'sheet', block), 'other', block));
    const env = {
      PR: '12',
      GH_TOKEN: 'token',
      GITHUB_REPOSITORY: 'o/r',
      AUTOMATIC: 'true',
      RECORD: 'true',
      HEAD_SHA: head,
      RUN_URL: 'u',
      SCENARIOS: 'sheet',
    };
    expect(await main(['attach'], { env, cwd: folder({}), log: () => {} })).toBe(1);
    expect(gh.body()).toContain('<!-- pr-gif:sheet -->\n**Not updated for `aaaaaaa`');
    expect(gh.body()).toContain('<!-- pr-gif:other -->\nRecorded automatically');
  });

  it('says the commit a run by hand recorded, from its manifest', async () => {
    const gh = fakeGh('2.103.3');
    const cwd = folder({
      'pr-gif/sheet/sheet-after.gif': GIF,
      'pr-gif/pr-gif.json': writeManifest({
        pr: 12,
        head,
        automatic: false,
        recorded: ['sheet'],
        failed: [],
      }),
    });
    const env = { PR: '12', GH_TOKEN: 'token', GITHUB_REPOSITORY: 'o/r' };
    expect(await main(['attach'], { env, cwd, log: () => {} })).toBe(0);
    expect(gh.body()).toContain('<!-- pr-gif:sheet -->\nRecorded at `aaaaaaa`.\n\n| Scenario |');
  });
});
