import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { main, parseApiFiles, parseInputs, readManifest, recordedBy, writeManifest } from './workflow.ts';

const SHA = 'a'.repeat(40);

describe('recordedBy, whole job names', () => {
  const job = (name: string) => [
    { name, conclusion: 'success', steps: [{ name: 'Record the GIFs', conclusion: 'success' }] },
  ];
  it('takes the reusable job alone or after a slash, and the own job only whole', () => {
    expect(recordedBy([{ name: 'Record the GIFs', conclusion: 'success' }])).toBe(true);
    expect(recordedBy([{ name: 'x/ Record the GIFs', conclusion: 'success' }])).toBe(true);
    expect(recordedBy([{ name: 'x Record the GIFs', conclusion: 'success' }])).toBe(false);
    expect(recordedBy([{ name: 'a / Record the GIFs 2', conclusion: 'success' }])).toBe(false);
    expect(recordedBy(job('Record and Attach GIFs'))).toBe(true);
    expect(recordedBy(job('My Record and Attach GIFs'))).toBe(false);
    expect(recordedBy(job('Record and Attach GIFs (x)'))).toBe(false);
  });
});

describe('parseInputs, whole values', () => {
  it('takes a commit only whole', () => {
    expect(parseInputs({ PR: '1', HEAD_SHA: SHA }).head).toBe(SHA);
    expect(() => parseInputs({ PR: '1', HEAD_SHA: `${SHA}0` })).toThrow(/full commit SHA/);
    expect(() => parseInputs({ PR: '1', HEAD_SHA: `0${SHA}` })).toThrow(/full commit SHA/);
  });
  it('splits scenarios at any run of spaces, commas and newlines', () => {
    expect(parseInputs({ PR: '1', SCENARIOS: 'a.ts, b.ts ,\n,c.ts' }).scenarios).toEqual(['a.ts', 'b.ts', 'c.ts']);
  });
});

describe('readManifest, the head', () => {
  it('takes a commit only whole', () => {
    const manifest = { pr: 1, head: SHA, automatic: false, recorded: [], failed: [] };
    expect(readManifest(writeManifest(manifest))).toEqual(manifest);
    for (const head of [`${SHA}0`, `0${SHA}`]) {
      expect(() => readManifest(writeManifest({ ...manifest, head }))).toThrow(/commit SHA/);
    }
  });
});

describe('parseApiFiles, lines that are no JSON', () => {
  it('passes them over', () => {
    expect(parseApiFiles('not json\n{"filename":"a.ts","status":"added"}\n\nnull\n{"filename":1}\n')).toEqual([
      { file: 'a.ts', removed: false },
    ]);
  });
});

describe('the record step', () => {
  const saved = { APP_ROOT: process.env.APP_ROOT };
  afterEach(() => {
    if (saved.APP_ROOT === undefined) delete process.env.APP_ROOT;
    else process.env.APP_ROOT = saved.APP_ROOT;
    vi.restoreAllMocks();
  });
  const app = () => {
    const root = mkdtempSync(path.join(tmpdir(), 'pr-gif-survivors-'));
    mkdirSync(path.join(root, '.github'));
    writeFileSync(path.join(root, '.github', 'ci.json'), JSON.stringify({ gif: {} }));
    process.env.APP_ROOT = root;
    return root;
  };
  const manifestOf = (root: string) => readManifest(readFileSync(path.join(root, 'pr-gif', 'pr-gif.json')));

  it('leaves out of the manifest a scenario whose name no block could hold', async () => {
    const root = app();
    const env = { PR: '7', SCENARIOS: 'a--b.ts ok.ts' };
    const run = (args: string[]) => (args[0] === 'a--b.ts' ? 1 : 0);
    expect(await main(['record'], { env, run, git: () => `${SHA}\n`, log: () => {} })).toBe(1);
    expect(manifestOf(root)).toMatchObject({ recorded: ['ok'], failed: [] });
  });

  it('does not count an entry of the output folder that is no folder', async () => {
    const root = app();
    const env = { PR: '7', SCENARIOS: 'a.ts' };
    const run = () => {
      mkdirSync(path.join(root, 'pr-gif'), { recursive: true });
      symlinkSync(path.join(root, 'nowhere'), path.join(root, 'pr-gif', 'dangling'));
      return 0;
    };
    expect(await main(['record'], { env, run, git: () => `${SHA}\n`, log: () => {} })).toBe(0);
    expect(manifestOf(root).recorded).toEqual(['a']);
  });

  it('runs cli.ts for each scenario, and fails the step when it fails', async () => {
    const root = app();
    const env = {
      PR: '7',
      SCENARIOS: 'missing.ts',
      HEAD_SHA: SHA,
      PATH: process.env.PATH,
      NODE_COMPILE_CACHE: process.env.NODE_COMPILE_CACHE,
    };
    vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(await main(['record'], { env, log: () => {} })).toBe(1);
    expect(manifestOf(root)).toMatchObject({ recorded: [], failed: ['missing'] });
  });
});
