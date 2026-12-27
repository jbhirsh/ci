import { describe, expect, it } from 'vitest';
import { names, posting, verdictOn } from './verdict.ts';

const rule =
  (...checks: { context: string; integration_id?: number | null }[]) =>
  () => [{ parameters: { required_status_checks: checks } }];
const of = (...checks: Parameters<typeof rule>) => posting(rule(...checks), 'o/r', 'main');

describe('posting', () => {
  it('keeps the old name while the rule requires it, under its source', () => {
    expect(of({ context: 'Visual changes', integration_id: 42 })).toEqual({ app: 42, old: true });
    for (const integration_id of [15368, null, undefined]) {
      expect(of({ context: 'Visual changes', integration_id })).toEqual({ app: undefined, old: true });
    }
  });

  it('takes the new name’s own source once the rule lists it, and drops the old name', () => {
    expect(of({ context: 'PR / Visual changes', integration_id: 42 })).toEqual({ app: 42, old: false });
    expect(
      of({ context: 'PR / Visual changes', integration_id: 15368 }, { context: 'Visual changes', integration_id: 42 }),
    ).toEqual({ app: undefined, old: true });
  });

  it('posts the new name alone where no rule requires either', () => {
    expect(of({ context: 'Other' })).toEqual({ app: undefined, old: false });
    expect(names({ old: false })).toEqual(['PR / Visual changes']);
    expect(names({ old: true })).toEqual(['PR / Visual changes', 'Visual changes']);
  });

  it('throws when the rule cannot be read', () => {
    const api = () => {
      throw new Error('HTTP 500');
    };
    expect(() => posting(api, 'o/r', 'main')).toThrow('HTTP 500');
  });
});

describe('verdictOn', () => {
  const status = (id: number, description: string, context = 'PR / Visual changes', target_url?: string) => ({
    id,
    context,
    state: 'success',
    description,
    target_url,
  });
  const read = (...list: ReturnType<typeof status>[]) =>
    verdictOn(
      () => list,
      'o/r',
      'abc',
      () => true,
    );

  it('passes over the screenshot run’s states, which share the row', () => {
    const verdict = status(1, 'No visual changes');
    expect(read(verdict, status(2, 'Screenshots: taking them'))).toEqual({
      state: 'success',
      description: 'No visual changes',
    });
    expect(read(status(2, 'Screenshots: P1 1/2'))).toBeNull();
  });

  it('falls back to the old name past a new one that only says how the run stands', () => {
    expect(
      read(status(2, 'Screenshots: taking them'), status(1, 'No screens taken', 'Visual changes'))?.description,
    ).toBe('No screens taken');
  });

  it('puts the mark back from the link, and reads one an older status holds in its text', () => {
    const url = 'https://github.com/o/r/actions/runs/1#vr:abcdef12@7+t';
    expect(read(status(1, '1 screen changed', undefined, url))?.description).toBe('1 screen changed [vr:abcdef12@7+t]');
    expect(read(status(1, '1 screen changed [vr:abcdef12@7]'))?.description).toBe('1 screen changed [vr:abcdef12@7]');
  });
});
