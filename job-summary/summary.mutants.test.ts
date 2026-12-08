// The edges of summary.ts that summary.test.ts leaves open: what the real file
// system and the real gh give it, what a thrown null or a bare error code
// reads as, and which runs git and the API are asked about.

import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { build, HISTORY, main, parseLoad, parseNotes, reportFiles } from './summary.ts';
import type { Gh } from './history.ts';
import type { Io } from './summary.ts';
import type { Model } from './model.ts';
import type { Git } from './source.ts';

const T0 = Date.parse('2026-10-29T10:00:00Z');
const at = (s: number) => new Date(T0 + s * 1000).toISOString();

const env = {
  JOB: 'Accessibility audit',
  GITHUB_REPOSITORY: 'jbhirsh/sift',
  GITHUB_RUN_ID: '42',
  GITHUB_RUN_ATTEMPT: '2',
};
const thisRun = {
  id: 42,
  run_number: 42,
  html_url: 'https://gh/run/42',
  head_branch: 'feat',
  head_sha: 'abcdef123',
  created_at: at(0),
  workflow_id: 7,
};
const job = {
  name: 'Accessibility audit',
  conclusion: null,
  started_at: at(0),
  completed_at: null,
  steps: [{ name: 'Audit', conclusion: 'success', started_at: at(0), completed_at: at(262) }],
};

function answers(more: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    'repos/jbhirsh/sift/actions/runs/42/attempts/2/jobs?per_page=100': { jobs: [job] },
    'repos/jbhirsh/sift/actions/runs/42': thisRun,
    'repos/jbhirsh/sift': { default_branch: 'main' },
    ...more,
  };
}

/** A fake gh over `all`, noting each endpoint it is asked. */
function fakeGh(more: Record<string, unknown> = {}) {
  const calls: string[] = [];
  const all = answers(more);
  const gh: Gh = (args) => {
    calls.push(args[1]);
    if (!(args[1] in all)) throw new Error(`HTTP 404: ${args[1]}`);
    return JSON.stringify(all[args[1]]);
  };
  return { gh, calls };
}

const noGit: Git = () => '';
const options: Io = {
  git: noGit,
  page: '<script>const data = /* __REPORT_DATA__ */ null;</script>',
  read: () => {
    throw new Error('ENOENT');
  },
  glob: () => [],
  now: T0 + 300_000,
};
const modelOf = (page: string | null): Model =>
  JSON.parse(
    (/const data = (.*);<\/script>/s.exec(page ?? '')?.[1] ?? 'null').replace(/\\u003c/g, '<'),
  );

describe('reportFiles', () => {
  it('trims each pattern before it is globbed', () => {
    expect(reportFiles('  r/x.xml  ', (p) => (p === 'r/x.xml' ? ['r/x.xml'] : []))).toEqual([
      'r/x.xml',
    ]);
  });
});

describe('reportFiles, blank lines', () => {
  it('globs no blank line', () => {
    expect(reportFiles('a\n\n   \nb', (p) => [p || 'blank'])).toEqual(['a', 'b']);
  });
});

describe('parseNotes', () => {
  it('reads nothing from JSON that is null, a string or a number', () => {
    expect(parseNotes('null')).toEqual([]);
    expect(parseNotes('"ab"')).toEqual([]);
    expect(parseNotes('5')).toEqual([]);
  });
});

describe('parseLoad', () => {
  it('leaves out a row of fewer than three fields', () => {
    expect(parseLoad(`${T0 / 1000},5\n\n${T0 / 1000 + 1},1,1`, T0, 300)).toEqual([
      { t: 1, load: 1, busy: 1 },
    ]);
  });

  it('keeps a sample on the very edge of the margin, either side', () => {
    const rows = `${T0 / 1000 - 60},1,1\n${T0 / 1000 + 360},2,2`;
    expect(parseLoad(rows, T0, 300)).toEqual([
      { t: 0, load: 1, busy: 1 },
      { t: 360, load: 2, busy: 2 },
    ]);
  });
});

describe('build', () => {
  it('reads the reports, notes and samples from the real file system and its glob', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'summary-mutants-'));
    writeFileSync(path.join(dir, 'a.xml'), '<testcase name="T" time="2"/>');
    writeFileSync(path.join(dir, 'notes.json'), '{"Cores":"4"}');
    writeFileSync(path.join(dir, 'load.csv'), `${T0 / 1000 + 10},5,50`);
    const built = await build(
      {
        ...env,
        JUNIT: path.join(dir, '*.xml'),
        NOTES: path.join(dir, 'notes.json'),
        LOAD: path.join(dir, 'load.csv'),
      },
      fakeGh().gh,
      { git: noGit, page: options.page, now: options.now },
    );
    const model = modelOf(built.report);
    expect(model.tests?.map((t) => t.name)).toEqual(['T']);
    expect(model.notes).toEqual([['Cores', '4']]);
    expect(model.load).toHaveLength(1);
  });

  it('asks for no notes or samples when none are named or left', async () => {
    const built = await build(env, fakeGh().gh, { ...options, read: () => '{"k":"v"}' });
    expect(modelOf(built.report)).toMatchObject({ notes: [], load: [] });
  });

  it('reads the settle time only when it is a number', async () => {
    const settle = async (value: string | undefined) =>
      modelOf((await build({ ...env, SETTLE: value }, fakeGh().gh, options)).report).settle;
    expect(await settle('80')).toBe(80);
    expect(await settle('')).toBeNull();
    expect(await settle('soon')).toBeNull();
    expect(await settle(undefined)).toBeNull();
  });

  it('gives a job with no steps none', async () => {
    const bare: Record<string, unknown> = { ...job };
    delete bare.steps;
    const gh = fakeGh({
      'repos/jbhirsh/sift/actions/runs/42/attempts/2/jobs?per_page=100': { jobs: [bare] },
    }).gh;
    expect(modelOf((await build(env, gh, options)).report).steps).toEqual([]);
    const missing = await build({ ...env, JOB: 'Other' }, fakeGh().gh, options);
    expect(missing.markdown).toContain('no job named "Other"');
  });

  it('links no report for a fork’s run, whose report is not published', async () => {
    const forked = {
      'repos/jbhirsh/sift/actions/runs/42': {
        ...thisRun,
        head_repository: { full_name: 'someone/sift' },
      },
    };
    const own = {
      'repos/jbhirsh/sift/actions/runs/42': {
        ...thisRun,
        head_repository: { full_name: 'jbhirsh/sift' },
      },
    };
    expect((await build(env, fakeGh(forked).gh, options)).markdown).not.toContain('Full report');
    expect((await build(env, fakeGh(own).gh, options)).markdown).toContain('Full report');
  });

  it('asks git only for a run with reports, and in the order the runs happened', async () => {
    const created = encodeURIComponent(`<${thisRun.created_at}`);
    const runs = 'repos/jbhirsh/sift/actions/workflows/7/runs?';
    const run = (id: number, sha: string, branch: string, ago: number) => ({
      ...thisRun,
      id,
      run_number: id,
      head_sha: sha,
      head_branch: branch,
      created_at: at(-ago),
    });
    const jobs = (id: number) => [
      `repos/jbhirsh/sift/actions/runs/${id}/jobs?per_page=100`,
      { jobs: [{ name: 'Accessibility audit', conclusion: 'success', completed_at: at(10) }] },
    ];
    const more = {
      [`${runs}branch=feat&status=completed&created=${created}&per_page=${HISTORY}`]: {
        workflow_runs: [run(41, 'new1', 'feat', 3600), run(40, 'old1', 'feat', 7200)],
      },
      [`${runs}branch=main&status=completed&created=${created}&per_page=${HISTORY}`]: {
        workflow_runs: [run(39, 'main1', 'main', 9000)],
      },
      ...Object.fromEntries([jobs(41), jobs(40), jobs(39)]),
    };
    const git =
      (calls: string[][]): Git =>
      (args) => {
        calls.push(args);
        if (args[0] === 'ls-files') return 'a.test.mjs\n';
        return '';
      };
    const withTests = { ...env, JUNIT: 'r/a.xml' };
    const calls: string[][] = [];
    await build(withTests, fakeGh(more).gh, {
      ...options,
      git: git(calls),
      glob: () => ['r/a.xml'],
      read: (f) => {
        if (f === 'r/a.xml') return '<testcase name="T" time="2"/>';
        throw new Error('ENOENT');
      },
      download: () => null,
    });
    const diffs = calls.filter((c) => c[0] === 'diff');
    // Each run against the one before it on its own branch, oldest first; main's is on another.
    expect(diffs).toEqual([
      ['diff', '--name-only', 'old1', 'new1'],
      ['diff', '--name-only', 'new1', 'abcdef123'],
    ]);
    const without: string[][] = [];
    await build(env, fakeGh(more).gh, { ...options, git: git(without), download: () => null });
    expect(without).toEqual([]);
  });

  it('reads the earlier runs of one branch once, without measurements', async () => {
    const { gh, calls } = fakeGh();
    await build(env, gh, options);
    expect(calls.filter((c) => c.includes('branch=main'))).toHaveLength(1);
  });

  it('says why a results file could not be read, from a thrown null or an error code', async () => {
    const reason = async (thrown: () => never) => {
      const built = await build({ ...env, MEASUREMENTS: 'probe.json' }, fakeGh().gh, {
        ...options,
        read: thrown,
      });
      return modelOf(built.report).measurements?.notes;
    };
    expect(
      await reason(() => {
        throw null;
      }),
    ).toEqual(["probe.json couldn't be read: null."]);
    expect(
      await reason(() => {
        throw Object.assign(new Error("ENOENT: no such file or directory, open 'probe.json'"), {
          code: 'ENOENT',
        });
      }),
    ).toEqual(["probe.json couldn't be read: not there."]);
  });
});

describe('main', () => {
  const saved = { PATH: process.env.PATH, GITHUB_STEP_SUMMARY: process.env.GITHUB_STEP_SUMMARY };
  afterEach(() => {
    process.env.PATH = saved.PATH;
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  function folder() {
    const dir = mkdtempSync(path.join(tmpdir(), 'summary-mutants-main-'));
    vi.stubEnv('GITHUB_STEP_SUMMARY', path.join(dir, 'summary.md'));
    vi.stubEnv('GITHUB_OUTPUT', path.join(dir, 'output'));
    return dir;
  }
  const artifact = (dir: string) =>
    path.join(dir, 'job-summary', 'job-summary-accessibility-audit');

  it('writes a record alone when there is no report, and no folder when there is neither', async () => {
    const warned = vi.spyOn(console, 'log').mockImplementation(() => {});
    const dir = folder();
    const withTests = {
      ...env,
      JOB: 'Accessibility audit',
      JUNIT: 'r/a.xml',
      RUNNER_TEMP: dir,
    };
    const lost = {
      ...options,
      glob: () => ['r/a.xml'],
      read: () => '<testcase name="T" time="2"/>',
    };
    // A job its run doesn't have: its tests are recorded, but there is no run to report.
    const gh = fakeGh({
      'repos/jbhirsh/sift/actions/runs/42/attempts/2/jobs?per_page=100': { jobs: [] },
    }).gh;
    await main(withTests, gh, lost);
    expect(existsSync(path.join(artifact(dir), 'record.json'))).toBe(true);
    expect(existsSync(path.join(artifact(dir), 'report.html'))).toBe(false);
    expect(existsSync(path.join(artifact(dir), 'section.md'))).toBe(true);
    expect(warned).not.toHaveBeenCalled();

    const none = folder();
    await main({ ...env, RUNNER_TEMP: none }, gh, options);
    expect(existsSync(path.join(none, 'job-summary'))).toBe(false);
    expect(existsSync(path.join(none, 'output'))).toBe(false);
  });

  it('asks the real gh, with its answers as text', async () => {
    const dir = folder();
    const bin = mkdtempSync(path.join(tmpdir(), 'summary-mutants-bin-'));
    mkdirSync(bin, { recursive: true });
    writeFileSync(path.join(bin, 'answers.json'), JSON.stringify(answers()));
    writeFileSync(
      path.join(bin, 'gh'),
      `#!${process.execPath}
const all = JSON.parse(require('node:fs').readFileSync(${JSON.stringify(path.join(bin, 'answers.json'))}, 'utf8'));
const answer = all[process.argv[3]];
if (answer === undefined) { console.error('HTTP 404'); process.exit(1); }
process.stdout.write(JSON.stringify(answer));
`,
    );
    chmodSync(path.join(bin, 'gh'), 0o755);
    process.env.PATH = `${bin}${path.delimiter}${saved.PATH}`;
    await main({ ...env, RUNNER_TEMP: dir }, undefined, options);
    expect(readFileSync(path.join(artifact(dir), 'record.json'), 'utf8')).toContain(
      '"seconds":300',
    );
    expect(readFileSync(path.join(artifact(dir), 'report.html'), 'utf8')).toContain('Audit');
  });
});
