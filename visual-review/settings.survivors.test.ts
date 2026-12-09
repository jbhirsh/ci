import { describe, expect, it } from 'vitest';
import { settings } from './settings.ts';

const ok = { workflow: 'visual.yml', job: 'visual', folders: ['tests/visual/*-snapshots/'] };

describe('settings: the globs', () => {
  const refused = (folders: unknown) =>
    expect(() => settings({ ...ok, folders })).toThrow('visual-review.folders must list globs');

  it('refuses a list with one bad glob among good ones, whichever bad it is', () => {
    refused(['good', 5]);
    refused(['good', '']);
    refused(['good', '/etc']);
    refused(['good', 'a/../b']);
    refused([5]);
    refused(['']);
    refused(['/etc']);
    refused(['..']);
  });

  it('takes every trailing slash off a glob', () => {
    expect(settings({ ...ok, folders: ['a//', 'b/', 'c'] })?.folders).toEqual(['a', 'b', 'c']);
    expect(settings({ ...ok, folders: ['a/b/c'] })?.folders).toEqual(['a/b/c']);
  });
});

describe('settings: the workflow and the job', () => {
  const refused = (more: object, message: string) =>
    expect(() => settings({ ...ok, ...more })).toThrow(message);

  it('wants a workflow file name, in whole', () => {
    refused({ workflow: 'visual.yml.bak' }, 'visual-review.workflow is');
    refused({ workflow: 'dir/visual.yml' }, 'visual-review.workflow is');
    refused({ workflow: ['visual.yml'] }, 'visual-review.workflow is');
    refused({ workflow: 'visual.yml\nx' }, 'visual-review.workflow is');
    expect(settings({ ...ok, workflow: 'e2e.yaml' })?.workflow).toBe('e2e.yaml');
  });

  it('wants a job name with something in it, on one line', () => {
    refused({ job: '  ' }, 'visual-review.job is');
    refused({ job: '' }, 'visual-review.job is');
    refused({ job: ['x'] }, 'visual-review.job is');
    refused({ job: 'a\nb' }, 'visual-review.job is');
    refused({ job: 'a\rb' }, 'visual-review.job is');
    expect(settings({ ...ok, job: ' a b ' })?.job).toBe(' a b ');
  });
});

describe('settings: the ratio', () => {
  it('is a number from 0 up to, but not including, 1', () => {
    for (const ratio of ['0.5', 1, -0.1, Number.NaN, null, [0.5]])
      expect(() => settings({ ...ok, ratio })).toThrow('visual-review.ratio must be a share');
    expect(settings({ ...ok, ratio: 0 })?.ratio).toBe(0);
    expect(settings({ ...ok, ratio: 0.99 })?.ratio).toBe(0.99);
    expect(settings(ok)?.ratio).toBe(0);
  });
});
