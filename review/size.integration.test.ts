import { describe, expect, it, vi } from 'vitest';
import { fileURLToPath } from 'node:url';
import { importOnly, runAsScript, stepOutputs } from '../lib/test-script.ts';
import { MAX_FILES, main, tooBig } from './size.ts';
import { appGit, testApp, writeFiles } from './testApp.ts';

describe('tooBig', () => {
  it('allows the limit itself and skips one file more', () => {
    expect(tooBig(MAX_FILES)).toBe(false);
    expect(tooBig(MAX_FILES + 1)).toBe(true);
    expect(tooBig(0)).toBe(false);
  });
});

/** A PR branch changing the given files. */
function pr(files: Record<string, string>, config = '{}') {
  const root = testApp({ '.github/ci.json': config });
  appGit(root, 'checkout', '-q', '-b', 'pr');
  writeFiles(root, files);
  appGit(root, 'add', '--', ...Object.keys(files));
  appGit(root, 'commit', '-q', '--no-gpg-sign', '-m', 'pr');
  return root;
}
const many = (n: number, dir = 'src', ext = 'ts') =>
  Object.fromEntries(Array.from({ length: n }, (_, i) => [`${dir}/f${i}.${ext}`, `x${i}\n`]));

describe('main', () => {
  it('counts the files a review reads', () => {
    const small = main({ BASE_REF: 'main' }, pr(many(MAX_FILES)));
    expect(small).toEqual({ skip: false, files: MAX_FILES });
  });
  it('skips a PR over the limit', () => {
    const big = main({ BASE_REF: 'main' }, pr(many(MAX_FILES + 1)));
    expect(big).toEqual({ skip: true, files: MAX_FILES + 1 });
  });
  it("leaves out lockfiles, images and the app's skip globs", () => {
    const config = JSON.stringify({ review: { skip: ['gen/**'] } });
    const files = {
      ...many(3),
      ...many(MAX_FILES, 'gen'),
      ...many(MAX_FILES, 'img', 'png'),
      'package-lock.json': '{}\n',
    };
    expect(main({ BASE_REF: 'main', CONFIG_REF: 'origin/main' }, pr(files, config))).toEqual({
      skip: false,
      files: 3,
    });
  });
});

describe('settings and base', () => {
  const skipSrc = JSON.stringify({ review: { skip: ['src/**'] } });
  /** A PR whose own copy of ci.json skips src/, where the base's doesn't. */
  const editsSettings = () => pr({ ...many(3), '.github/ci.json': skipSrc });

  it("reads the app's settings from CONFIG_REF, not from the PR's own copy", () => {
    expect(main({ BASE_REF: 'main', CONFIG_REF: 'origin/main' }, editsSettings()).files).toBe(4);
    expect(main({ BASE_REF: 'main' }, editsSettings()).files).toBe(1);
  });
  it('compares with main when BASE_REF is empty or missing', () => {
    expect(main({}, pr(many(2))).files).toBe(2);
    expect(main({ BASE_REF: '' }, pr(many(2))).files).toBe(2);
  });
  it('compares with the base it is given', () => {
    const root = pr(many(2));
    appGit(root, 'update-ref', 'refs/remotes/origin/dev', 'HEAD');
    expect(main({ BASE_REF: 'dev' }, root).files).toBe(0);
  });
});

describe('size.ts as a script', () => {
  it('writes the step outputs for the checkout', async () => {
    const file = fileURLToPath(new URL('./size.ts', import.meta.url));
    const out = stepOutputs();
    await runAsScript(file, [], {
      GITHUB_OUTPUT: out.file,
      APP_ROOT: pr(many(MAX_FILES + 1)),
      BASE_REF: 'main',
    });
    expect(out.read()).toEqual({ skip: 'true', files: String(MAX_FILES + 1) });
  });
  it('does not run its command line when imported', async () => {
    const out = stepOutputs();
    vi.stubEnv('GITHUB_OUTPUT', out.file);
    await importOnly(fileURLToPath(new URL('./size.ts', import.meta.url)));
    vi.unstubAllEnvs();
    expect(out.read()).toEqual({});
  });
});
