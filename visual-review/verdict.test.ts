import { describe, expect, it } from 'vitest';
import { names, posting } from './verdict.ts';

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
