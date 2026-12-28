import { describe, expect, it, vi } from 'vitest';
import { main, writeManifest } from './workflow.ts';
import { recordedLine, withBlock } from './publish.ts';
import { GIF, attachingGh, dropping, folder, head } from './test-workflow.ts';

vi.mock('node:child_process', async () => (await import('../lib/test-programs.ts')).childProcess);

describe('main, attaching', () => {
  it("attaches an automatic run's GIFs at its commit, marks what failed, drops what the PR no longer changes", async () => {
    const gh = attachingGh();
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
    const gh = attachingGh();
    gh.setBody(auto);
    expect(await main(['attach'], { env: dropping, cwd: folder({}), log: () => {} })).toBe(0);
    expect(gh.body()).toBe('Intro');
  });

  it('stops for a moved head', async () => {
    const gh = attachingGh();
    const logs: string[] = [];
    gh.setBody(auto);
    gh.setHead('b'.repeat(40));
    expect(await main(['attach'], { env: dropping, cwd: folder({}), log: (l) => logs.push(l) })).toBe(0);
    expect(gh.body()).toBe(auto);
    expect(logs.at(-1)).toMatch(/head moved on to bbbbbbb from aaaaaaa/);
  });

  it('marks the changed scenarios not updated when the recording left nothing, dropping none', async () => {
    const gh = attachingGh();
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
    const gh = attachingGh();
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
