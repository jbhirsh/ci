import { beforeEach, describe, expect, it, vi } from 'vitest';

// Loaded afresh for each test, or Stryker would miss changes to its constants.
let manifestProblems: (typeof import('./manifest.ts'))['manifestProblems'];
let pathProblem: (typeof import('./manifest.ts'))['pathProblem'];
beforeEach(async () => {
  vi.resetModules();
  ({ manifestProblems, pathProblem } = await import('./manifest.ts'));
});

const all = ['BoardGames', 'fog-and-frontier', 'sift'];
const entry = (more: Record<string, unknown> = {}) => ({
  path: '.github/workflows/a.yml',
  source: 'sync/callers/a.yml',
  apps: all,
  ...more,
});
const manifest = (files: unknown[] = [entry()], unsynced: unknown[] = []) => ({
  files,
  unsynced,
});

describe('pathProblem, which message', () => {
  it('says relative for a leading slash or a drive, and empty segment for a trailing slash', () => {
    expect(pathProblem('/a')).toBe('must be relative');
    expect(pathProblem('C:/x')).toBe('must be relative');
    expect(pathProblem('c:x')).toBe('must be relative');
    expect(pathProblem('a/')).toBe('must have no empty, "." or ".." segment');
    expect(pathProblem('dir/c:x')).toBeNull();
  });
});

describe('manifestProblems, edges', () => {
  it('wants a reason with text in it, not blanks or a number', () => {
    for (const why of [' ', '', 5, null, undefined]) {
      expect(
        manifestProblems(manifest([entry({ apps: ['sift'], variants: { sift: { source: 'x.yml', why } } })])),
        String(why),
      ).toEqual(['files[0].variants.sift.why must say why the app differs']);
      expect(manifestProblems(manifest([], [{ source: 'x.yml', why }])), String(why)).toEqual([
        'unsynced[0].why must say why no app holds a copy',
      ]);
    }
  });

  it('reads an entry that is no object, or has no path, without throwing', () => {
    expect(manifestProblems(manifest([null, 5, {}]))).toEqual(
      expect.arrayContaining(['files[0] must be an object', 'files[1] must be an object']),
    );
    expect(manifestProblems(manifest([{ apps: ['sift'] }])).join('\n')).toMatch(
      /files\[0\]\.path must be a non-empty string/,
    );
  });

  it('reads a variant that is no object while it lists what files carry', () => {
    const found = manifestProblems(manifest([entry({ apps: ['sift'], variants: { sift: null } })]));
    expect(found).toEqual(['files[0].variants.sift must be an object with a source and a why']);
  });

  it('counts a variant of an app that is not an app as one of no file app', () => {
    const found = manifestProblems(
      manifest([entry({ apps: ['nope'], variants: { nope: { source: 'x.yml', why: 'w' } } })]),
    );
    expect(found).toContain('files[0].apps: "nope" is not an app');
    expect(found).toContain(`files[0].variants.nope: "nope" is not one of this file's apps`);
    const odd = manifestProblems(
      manifest([entry({ apps: 'sift', variants: { 'Stryker was here': { source: 'x.yml', why: 'w' } } })]),
    );
    expect(odd).toContain(`files[0].variants.Stryker was here: "Stryker was here" is not one of this file's apps`);
  });

  it('does not call a source listed twice when its path was no path', () => {
    const found = manifestProblems(
      manifest(
        [],
        [
          { source: '/a', why: 'w' },
          { source: '/a', why: 'w' },
        ],
      ),
    );
    expect(found.join('\n')).not.toMatch(/listed twice/);
    expect(found).toHaveLength(2);
  });
});
