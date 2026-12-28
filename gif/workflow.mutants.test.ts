// The workflow.ts edges happy paths leave: exact messages, outputs and
// arguments, the command line. Real git and gh: workflow.mutants.integration.test.ts.

import { mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { importOnly, runAsScript } from '../lib/test-script.ts';
import {
  automaticChange,
  checkRun,
  collectGifs,
  main,
  parseApiFiles,
  parseInputs,
  parseNameStatus,
  readManifest,
  recordRuns,
  runEntry,
  screenRun,
} from './workflow.ts';
import { recordedLine, withBlock } from './publish.ts';
import type { Pull, WorkflowRun } from './workflow.ts';
import {
  GIF,
  HEAD,
  folder,
  saved,
  app,
  event,
  pull,
  world,
  attachEnv,
  stateGh,
  manifestFile,
} from './test-workflow-mutants.ts';

describe('parseInputs', () => {
  it("takes a run's id of any length, and only digits", () => {
    for (const id of ['5', '123']) {
      expect(parseInputs({ PR: '7', AFTER_RUN: id }).afterRun).toBe(id);
    }
    expect(() => parseInputs({ PR: '7', AFTER_RUN: 'x1' })).toThrow("AFTER_RUN is a run's id");
    expect(() => parseInputs({ PR: '7', AFTER_RUN: '0' })).toThrow("AFTER_RUN is a run's id");
  });
});

describe('recordRuns', () => {
  it('wants every scenario of an automatic CI-videos run to be a plain name', () => {
    const inputs = {
      pr: '7',
      scenarios: ['swipe', 'a/b'],
      sideBySide: false,
      afterOnly: false,
      automatic: true,
      head: HEAD,
      afterRun: '5',
    };
    expect(() => recordRuns('ci-videos', inputs)).toThrow('as plain names');
  });
});

describe('readManifest', () => {
  const good = { pr: 1, head: HEAD, automatic: true, recorded: [], failed: [] };
  const read = (value: unknown) => readManifest(JSON.stringify(value));

  it('reads the least a manifest may hold', () => {
    expect(read(good)).toEqual(good);
  });

  it('says what is wrong with anything else', () => {
    expect(() => read(null)).toThrow("isn't an object");
    expect(() => readManifest('7')).toThrow("isn't an object");
    const missing: Record<string, unknown> = { ...good };
    delete missing.failed;
    expect(() => read(missing)).toThrow('must hold exactly pr, head, automatic, recorded, failed');
    expect(() => read({ ...good, extra: 1 })).toThrow('must hold exactly');
    expect(() => read({ ...good, pr: 1.5 })).toThrow("pr isn't a PR number");
    expect(() => read({ ...good, pr: 0 })).toThrow("pr isn't a PR number");
    expect(() => read({ ...good, pr: '1' })).toThrow("pr isn't a PR number");
    expect(() => read({ ...good, head: 5 })).toThrow("head isn't a commit SHA");
    expect(() => read({ ...good, head: [HEAD] })).toThrow("head isn't a commit SHA");
    expect(() => read({ ...good, automatic: 'yes' })).toThrow("automatic isn't true or false");
    expect(() => read({ ...good, recorded: [5] })).toThrow("lists aren't scenario names");
    expect(() => read({ ...good, failed: [5] })).toThrow("lists aren't scenario names");
    expect(() => read({ ...good, failed: 'a' })).toThrow("lists aren't scenario names");
  });
});

describe('parseNameStatus and parseApiFiles', () => {
  it('stops at a status with no file after it, or an empty status', () => {
    expect(parseNameStatus('M\0a\0D')).toEqual([{ file: 'a', removed: false }]);
    expect(parseNameStatus('M\0a\0\0x\0')).toEqual([{ file: 'a', removed: false }]);
  });

  it('wants a line of the API to hold both a file name and a status', () => {
    expect(
      parseApiFiles(
        [
          '{"filename":"a"}',
          '{"status":"added"}',
          '{"filename":1,"status":"added"}',
          '{"filename":"b","status":1}',
          '',
          '   ',
          'null',
          '{"filename":"c","status":"added"}',
        ].join('\n'),
      ),
    ).toEqual([{ file: 'c', removed: false }]);
  });
});

describe('screenRun and checkRun', () => {
  const run: WorkflowRun = {
    id: 5,
    event: 'pull_request',
    conclusion: 'success',
    head_sha: HEAD,
    html_url: 'u',
    head_repository: { full_name: 'o/r' },
  };
  const pull: Pull = {
    number: 12,
    state: 'open',
    body: '',
    head: { sha: HEAD, repo: { full_name: 'o/r' } },
  };
  const facts = { run, pull, repo: 'o/r', fork: false, changed: [], source: 'web' as const };

  it("calls a run with no head repository a fork's", () => {
    expect(screenRun({ ...run, head_repository: null }, 'o/r')).toEqual({ fork: true });
    expect(screenRun({ ...run, head_repository: undefined }, 'o/r')).toEqual({ fork: true });
  });

  it('names the scenarios sorted, once each', () => {
    const verdict = checkRun({
      ...facts,
      changed: ['scripts/b.ts', 'scripts/a.ts', 'scripts/b.ts'],
      recorded: true,
    });
    expect(verdict.names).toEqual(['a', 'b']);
    expect(verdict.why).toBe('#12 changes a, b');
  });

  it("takes a sift PR's scenarios, not a run's word, as the recording", () => {
    expect(checkRun({ ...facts, source: 'ci-videos', changed: [], recorded: true })).toMatchObject({
      go: false,
      record: false,
      why: '#12 changes no GIF scenario',
    });
    expect(checkRun({ ...facts, source: 'ci-videos', fork: true, changed: [], recorded: true })).toMatchObject({
      status: null,
    });
  });

  it("says each side's short commit when the head moved on", () => {
    const moved = { ...pull, head: { sha: 'b'.repeat(40), repo: pull.head.repo } };
    expect(checkRun({ ...facts, pull: moved, recorded: true })).toMatchObject({
      go: false,
      status: null,
      why: "#12's head is bbbbbbb now, not aaaaaaa: its own run follows",
    });
  });

  it("treats a PR from another repository, or with none, as a fork's", () => {
    const state = (p: Pull) => checkRun({ ...facts, pull: p, recorded: true, changed: ['scripts/a.ts'] });
    for (const repo of [{ full_name: 'x/r' }, null]) {
      expect(state({ ...pull, head: { sha: HEAD, repo } })).toMatchObject({
        go: false,
        status: { state: 'success' },
        why: "#12 is a fork's: nothing is attached",
      });
    }
  });

  it('says what a fork gets, by the app, and what a recording gets, by the app', () => {
    const fork = (source: 'web' | 'ci-videos') =>
      checkRun({
        ...facts,
        fork: true,
        source,
        recorded: true,
        changed: source === 'web' ? ['scripts/a.ts'] : ['e2e/gifs/a.yaml'],
      }).status;
    expect(fork('web')).toEqual({
      state: 'success',
      description: "A fork's PR: recorded, not attached. Run PR GIFs by hand if you trust it",
    });
    expect(fork('ci-videos')).toEqual({
      state: 'success',
      description: "A fork's PR: not recorded here. Run PR GIFs by hand if you trust it",
    });
    expect(checkRun({ ...facts, recorded: true }).status).toEqual({
      state: 'pending',
      description: 'Checking and attaching the GIFs',
    });
    expect(checkRun({ ...facts, source: 'ci-videos', changed: ['e2e/gifs/a.yaml'] }).status).toEqual({
      state: 'pending',
      description: 'Making and attaching the GIFs',
    });
  });
});

describe('automaticChange', () => {
  it('never marks a block attached by hand as not updated, though its scenario failed', () => {
    const body = withBlock('', 'manual', `${recordedLine('2'.repeat(40))}\n\n| by hand |`);
    expect(automaticChange({ scenarios: [], failed: ['manual'], keep: null, head: HEAD, runUrl: 'u' })(body)).toBe(
      body,
    );
    const auto = withBlock('', 'auto', `${recordedLine('2'.repeat(40), { automatic: true })}\n\n| t |`);
    expect(automaticChange({ scenarios: [], failed: ['auto'], keep: null, head: HEAD, runUrl: 'u' })(auto)).toContain(
      '**Not updated for `aaaaaaa`',
    );
  });
});

describe('collectGifs', () => {
  it('lists the folders sorted, whatever order the directory hands them over in', () => {
    const root = folder({
      'pr-gif/a/a-after.gif': GIF,
      'pr-gif/b/b-after.gif': GIF,
      'pr-gif/c/c-after.gif': GIF,
      'pr-gif/d/d-after.gif': GIF,
    });
    expect(collectGifs(root).map((s) => s.name)).toEqual(['a', 'b', 'c', 'd']);
    const reversed = folder({
      'pr-gif/d/d-after.gif': GIF,
      'pr-gif/c/c-after.gif': GIF,
      'pr-gif/b/b-after.gif': GIF,
      'pr-gif/a/a-after.gif': GIF,
    });
    expect(collectGifs(reversed).map((s) => s.name)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('passes over a stray file, whatever its name', () => {
    const root = folder({ 'pr-gif/a/a-after.gif': GIF, 'pr-gif/two words.txt': 'x' });
    expect(collectGifs(root).map((s) => s.name)).toEqual(['a']);
  });

  it('closes each file it reads', () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 60; i++) files[`pr-gif/s${i}/s${i}-after.gif`] = GIF;
    const root = folder(files);
    const before = readdirSync('/proc/self/fd').length;
    expect(collectGifs(root)).toHaveLength(60);
    expect(readdirSync('/proc/self/fd').length - before).toBeLessThan(10);
  });
});

describe('the command line', () => {
  afterEach(() => {
    process.exitCode = undefined;
    vi.restoreAllMocks();
  });

  it("leaves a step's code as the exit code", async () => {
    await runEntry(['x'], async () => 3);
    expect(process.exitCode).toBe(3);
  });

  it('prints a failure, and its cause, and exits 1', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await runEntry([], async () => {
      throw new Error('no button', { cause: new Error('timed out') });
    });
    expect(process.exitCode).toBe(1);
    expect(error.mock.calls).toEqual([['no button'], ['timed out']]);
    error.mockClear();
    await runEntry([], async () => {
      throw new Error('alone');
    });
    await runEntry([], async () => {
      throw 'stopped';
    });
    expect(error.mock.calls).toEqual([['alone'], ['stopped']]);
  });

  it('runs nothing when it is only imported', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const file = path.resolve(import.meta.dirname, 'workflow.ts');
    expect(await importOnly(file)).toBeUndefined();
    expect(error).not.toHaveBeenCalled();
  });

  it('gives main the arguments after the script', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const file = path.resolve(import.meta.dirname, 'workflow.ts');
    expect(await runAsScript(file, ['wat'], {})).toBe(1);
    expect(error.mock.calls).toEqual([['usage: node gif/workflow.ts source | changed | record | check | attach']]);
    const root = folder({ '.github/ci.json': JSON.stringify({ gif: { source: 'ci-videos' } }) });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(await runAsScript(file, ['source'], { APP_ROOT: root })).toBe(0);
    expect(log.mock.calls).toEqual([['gif.source: ci-videos']]);
  });
});

describe('main', () => {
  afterEach(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  const jobs = {
    jobs: [{ name: 'gif / Record the GIFs', conclusion: 'success' }],
  };

  describe('changed', () => {
    const base = 'b'.repeat(40);
    const pr = (output: string) => ({
      GITHUB_OUTPUT: output,
      EVENT_NAME: 'pull_request',
      PR: '12',
      BASE_SHA: base,
      HEAD_SHA: HEAD,
    });
    const noGit = () => {
      throw new Error('git was asked');
    };

    it('says it ran by hand', async () => {
      app({});
      const logs: string[] = [];
      await main(['changed'], {
        env: { EVENT_NAME: 'workflow_dispatch', PR: '9', SCENARIOS: 'a.ts' },
        log: (l) => logs.push(l),
      });
      expect(logs).toEqual(['pr-gif: run by hand for #9']);
    });

    it('asks no git of an app whose CI records its scenarios, or with no scenarios folder', async () => {
      const out = path.join(folder({}), 'output');
      const logs: string[] = [];
      app({ source: 'ci-videos', scenarios: 'e2e/gifs' });
      await main(['changed'], { env: pr(out), git: noGit, log: (l) => logs.push(l) });
      app({});
      await main(['changed'], { env: pr(out), git: noGit, log: (l) => logs.push(l) });
      expect(logs).toEqual([
        "pr-gif: this app's CI records its scenarios: pr-gif-attach.yml takes its run",
        'pr-gif: #12 changes no scenario in (gif.scenarios unset): nothing to record',
      ]);
    });

    it('says what a web PR changes, or that it changes none', async () => {
      app({ scenarios: 'scripts/gif-scenarios' });
      const out = path.join(folder({}), 'output');
      const diff = (text: string) => (args: string[]) => (args[0] === 'merge-base' ? `${base}\n` : text);
      const logs: string[] = [];
      await main(['changed'], {
        env: pr(out),
        git: diff('M\0README.md\0'),
        log: (l) => logs.push(l),
      });
      expect(readFileSync(out, 'utf8')).toBe(`pr=12\nscenarios=\nhead=${HEAD}\nautomatic=true\nrecord=false\n`);
      await main(['changed'], {
        env: pr(out),
        git: diff('M\0scripts/gif-scenarios/a.ts\0A\0scripts/gif-scenarios/b.ts\0'),
        log: (l) => logs.push(l),
      });
      expect(logs).toEqual([
        'pr-gif: #12 changes no scenario in scripts/gif-scenarios: nothing to record',
        'pr-gif: #12 changes scripts/gif-scenarios/a.ts, scripts/gif-scenarios/b.ts: recording them',
      ]);
    });
  });

  describe('check', () => {
    it('stops with every output false, and says why', async () => {
      app({});
      const w = world({ ...event, conclusion: 'cancelled' });
      expect(await w.check()).toBe(0);
      expect(w.text()).toBe(`go=false\nrecord=false\nreport=false\npr=\nhead=${HEAD}\n`);
      expect(w.logs).toEqual(['pr-gif: nothing to do: the run ended cancelled']);
    });

    it('needs a workflow_run event', async () => {
      app({});
      await expect(world(null).check()).rejects.toThrow('pr-gif: check runs on a workflow_run event');
    });

    it('says which head it found no PR for', async () => {
      app({});
      const w = world({ ...event, pull_requests: undefined });
      await w.check();
      expect(w.logs).toEqual([`pr-gif: nothing to do: no open PR has aaaaaaa as its head`]);
    });

    it("finds a fork's PR by its head's SHA among the branch's open ones", async () => {
      app({ scenarios: 'scripts/gif-scenarios' });
      const other = {
        ...pull,
        number: 3,
        head: { sha: 'c'.repeat(40), repo: { full_name: 'x/r' } },
      };
      const forkPull = { ...pull, head: { sha: HEAD, repo: { full_name: 'x/r' } } };
      for (const head_repository of [{ full_name: 'x/r' }, null]) {
        const w = world(
          { ...event, head_repository, pull_requests: undefined },
          {
            'repos/o/r/pulls?state=open&head=%3Afeature': [other, forkPull],
            'repos/o/r/pulls/12/files': '',
            'repos/o/r/actions/runs/5/jobs': jobs,
          },
        );
        await w.check();
        expect(w.logs).toEqual(["pr-gif: #12 is a fork's: nothing is attached"]);
      }
    });

    it("links a fork's status to the recording's run, and a sift fork's to this one", async () => {
      app({ scenarios: 'scripts/gif-scenarios' });
      const forkRun = {
        ...event,
        head_repository: { full_name: 'x/r', owner: { login: 'x' } },
        pull_requests: [],
      };
      const forkPull = { ...pull, head: { sha: HEAD, repo: { full_name: 'x/r' } } };
      const w = world(forkRun, {
        'repos/o/r/pulls?state=open&head=x%3Afeature': [forkPull],
        'repos/o/r/pulls/12/files': '{"filename":"scripts/gif-scenarios/a.ts","status":"added"}',
        'repos/o/r/actions/runs/5/jobs': jobs,
      });
      await w.check();
      expect(w.calls.at(-1)).toEqual([
        '-X',
        'POST',
        `repos/o/r/statuses/${HEAD}`,
        '-f',
        'state=success',
        '-f',
        'context=PR GIFs',
        '-f',
        "description=A fork's PR: recorded, not attached. Run PR GIFs by hand if you trust it",
        '-f',
        `target_url=${event.html_url}`,
      ]);
    });

    it("asks no jobs of a sift run, and links this run's page on the server it runs on", async () => {
      app({ source: 'ci-videos', scenarios: 'e2e/gifs' });
      const answers = {
        'repos/o/r/pulls/12/files': '{"filename":"e2e/gifs/swipe.yaml","status":"added"}',
        'repos/o/r/pulls/12': pull,
      };
      const w = world(event, answers, { GITHUB_SERVER_URL: 'https://ghe.example' });
      await w.check();
      expect(w.outputs()).toEqual({
        go: 'true',
        record: 'true',
        report: 'true',
        pr: '12',
        head: HEAD,
        scenarios: 'swipe',
        'artifact-run': '',
        'run-url': 'https://ghe.example/o/r/actions/runs/77',
      });
      expect(w.calls.some((c) => c.some((a) => a.includes('/jobs')))).toBe(false);
      expect(w.calls.at(-1)).toEqual([
        '-X',
        'POST',
        `repos/o/r/statuses/${HEAD}`,
        '-f',
        'state=pending',
        '-f',
        'context=PR GIFs',
        '-f',
        'description=Making and attaching the GIFs',
        '-f',
        'target_url=https://ghe.example/o/r/actions/runs/77',
      ]);
      const github = world(event, answers);
      delete (github.env as Record<string, string | undefined>).GITHUB_SERVER_URL;
      await github.check();
      expect(github.outputs()['run-url']).toBe('https://github.com/o/r/actions/runs/77');
    });

    it('refuses an output with a line break', async () => {
      app({});
      const w = world(
        { ...event, html_url: 'https://github.com/o/r/actions/runs/5\nx=1' },
        { 'repos/o/r/pulls/12': pull, 'repos/o/r/actions/runs/5/jobs': jobs },
      );
      await expect(w.check()).rejects.toThrow('pr-gif: output run-url holds a line break');
    });
  });

  describe('record', () => {
    const env = { PR: '7', SCENARIOS: 'a.ts' };

    it('names a scenario by the folder its recording made, not a stray file or a broken link', async () => {
      const root = app({});
      const run = () => {
        mkdirSync(path.join(root, 'pr-gif'), { recursive: true });
        writeFileSync(path.join(root, 'pr-gif', 'a-note.txt'), 'x');
        symlinkSync('/nonexistent-target', path.join(root, 'pr-gif', 'dangling'));
        return 0;
      };
      expect(await main(['record'], { env, run, git: () => `${HEAD}\n`, log: () => {} })).toBe(0);
      expect(readManifest(readFileSync(path.join(root, 'pr-gif', 'pr-gif.json')))).toMatchObject({
        recorded: ['a'],
      });
    });

    it('leaves a folder name a description could not hold out of the manifest, but still fails', async () => {
      const root = app({});
      const made = (code: number) => () => {
        mkdirSync(path.join(root, 'pr-gif', 'bad name'), { recursive: true });
        return code;
      };
      const manifest = () => readManifest(readFileSync(path.join(root, 'pr-gif', 'pr-gif.json')));
      const git = () => `${HEAD}\n`;
      expect(await main(['record'], { env, run: made(0), git, log: () => {} })).toBe(0);
      expect(manifest()).toMatchObject({ recorded: [], failed: [] });
      app({});
      expect(await main(['record'], { env, run: made(1), git, log: () => {} })).toBe(1);
    });

    it('says which scenarios or PR failed, as each app runs them', async () => {
      const git = () => `${HEAD}\n`;
      const logs: string[] = [];
      const log = (l: string) => logs.push(l);
      app({ source: 'ci-videos' });
      await main(['record'], { env: { PR: '7' }, run: () => 1, git, log });
      app({ source: 'ci-videos' });
      await main(['record'], {
        env: {
          PR: '7',
          SCENARIOS: 'swipe,sheet',
          AUTOMATIC: 'true',
          HEAD_SHA: HEAD,
          AFTER_RUN: '5',
        },
        run: () => 1,
        git,
        log,
      });
      expect(logs).toEqual([
        'pr-gif: 7 failed; nothing will be attached',
        'pr-gif: swipe, sheet failed; what recorded will be attached, and the rest marked not updated',
      ]);
    });
  });

  describe('attach', () => {
    it('says the commit that was recorded in full short, in the message it refuses with', async () => {
      stateGh();
      const cwd = folder({
        'pr-gif/s/s-after.gif': GIF,
        'pr-gif/pr-gif.json': manifestFile({ head: 'c'.repeat(40), recorded: ['s'] }),
      });
      await expect(main(['attach'], { env: { ...attachEnv, RECORD: 'true' }, cwd })).rejects.toMatchObject({
        message: 'pr-gif: the artifact was recorded at ccccccc, not aaaaaaa',
      });
    });
  });
});
