import { describe, expect, it } from 'vitest';
import { settings } from './settings.ts';

const ok = { workflow: 'visual.yml', job: 'visual', folders: ['tests/visual/*-snapshots/'] };

describe('settings: the share that makes a change minor', () => {
  it('may be anything from 0 up to and including 1', () => {
    expect(settings({ ...ok, minor: 1 })?.minor).toBe(1);
    expect(settings({ ...ok, minor: 0 })?.minor).toBe(0);
    expect(() => settings({ ...ok, minor: 1.01 })).toThrow('minor must be a share from 0 up to 1');
    expect(() => settings({ ...ok, minor: -0.01 })).toThrow('minor must be a share');
  });
});
