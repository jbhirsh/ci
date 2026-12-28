import { describe, expect, it } from 'vitest';
import type { Api } from '../lib/comment.ts';
import { RAN_TITLE, ranMessage, reviewed } from './history.ts';

const run = (id: number, conclusion: string | null, annotations = 1, slug = 'github-actions') => ({
  id,
  conclusion,
  app: { slug },
  output: { annotations_count: annotations },
});
const note = { title: RAN_TITLE, message: ranMessage(7, 'main') };
const at = { repo: 'o/r', sha: 'abc', pr: 7, base: 'main' };

function api(runs: object[], notes: Record<number, object[]> = {}): Api {
  return (_method, route) => {
    if (route.includes('/commits/')) return { check_runs: runs };
    const id = Number(/check-runs\/(\d+)\/annotations/.exec(route)?.[1]);
    return notes[id] ?? [];
  };
}

describe('reviewed', () => {
  it('is none without a check run that reviewed', () => {
    expect(reviewed(api([]), at)).toBe('none');
    expect(reviewed(api([run(1, 'success', 0), run(2, 'success')]), at)).toBe('none');
    expect(reviewed(api([{ id: 3, conclusion: 'success', app: { slug: 'github-actions' } }]), at)).toBe('none');
  });
  it('asks for no notes of a check run without any, and reads one with no app', () => {
    const routes: string[] = [];
    const seen: Api = (method, route) => {
      routes.push(route);
      return api([run(1, 'success', 0), { id: 2, conclusion: 'success' }])(method, route);
    };
    expect(reviewed(seen, at)).toBe('none');
    expect(routes).toHaveLength(1);
  });
  it('follows the newest review, passing over later skips', () => {
    const runs = [run(1, 'success'), run(2, 'failure'), run(3, 'success', 0)];
    expect(reviewed(api(runs, { 1: [note], 2: [note] }), at)).toBe('failed');
    expect(reviewed(api([run(5, 'success'), run(4, 'failure')], { 4: [note], 5: [note] }), at)).toBe('passed');
  });
  it('counts a cancelled or unfinished review as failed', () => {
    expect(reviewed(api([run(1, 'cancelled')], { 1: [note] }), at)).toBe('failed');
    expect(reviewed(api([run(1, null)], { 1: [note] }), at)).toBe('failed');
  });
  it('ignores another PR, another base, another title and another app', () => {
    for (const other of [
      { title: RAN_TITLE, message: ranMessage(8, 'main') },
      { title: RAN_TITLE, message: ranMessage(7, 'dev') },
      { title: 'other', message: note.message },
    ]) {
      expect(reviewed(api([run(1, 'success')], { 1: [other] }), at)).toBe('none');
    }
    expect(reviewed(api([run(1, 'success', 1, 'someone')], { 1: [note] }), at)).toBe('none');
  });
});
