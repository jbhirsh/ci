import { describe, expect, it, vi } from 'vitest';
import { compareKeys, parseKeys, runKnip, settings } from './run.ts';

describe('runKnip', () => {
  it("runs the app's knip, taking exit 1 as findings", () => {
    const spawn = vi.fn(() => ({ status: 1, stdout: '{"issues":[]}', stderr: '' }));
    expect(runKnip('/app', spawn)).toEqual({ issues: [] });
    expect(spawn).toHaveBeenCalledWith('npx', ['--no-install', 'knip', '--reporter', 'json', '--no-progress'], '/app');
  });

  it('fails when knip breaks', () => {
    expect(() => runKnip('/app', () => ({ status: 2, stdout: '', stderr: 'boom\n' }))).toThrow(
      'knip failed (exit 2): boom',
    );
  });
});

describe('settings', () => {
  it('draws src by default, or the folders given', () => {
    expect(settings({})).toEqual({ graph: ['src'] });
    expect(settings({ graph: ['src', 'api'] })).toEqual({ graph: ['src', 'api'] });
  });

  it.each([[[]], ['src'], [['']], [['--output-type']], [[1]]])('refuses %j', (graph) => {
    expect(() => settings({ graph })).toThrow('audit.graph must be a list of folders');
  });
});

describe('compareKeys', () => {
  it('passes fewer findings with none new, counting repeats', () => {
    const result = compareKeys(['a', 'b', 'b'], ['b']);
    expect(result.pass).toBe(true);
    expect(result.text).toBe('Findings: 3 in the audit, 1 now (2 gone).\nProved: fewer findings, and none new.');
  });

  it('fails a key counted more often than before, though the total fell', () => {
    const result = compareKeys(['a', 'b', 'c'], ['b', 'b']);
    expect(result.pass).toBe(false);
    expect(result.text).toContain('New:\n- b\nNot proved: the fix added findings.');
  });

  it('fails no fewer findings', () => {
    expect(compareKeys(['a'], ['a']).text).toContain('Not proved: no fewer findings.');
    expect(compareKeys([], []).pass).toBe(false);
  });
});

describe('parseKeys', () => {
  it('reads a list of keys', () => {
    expect(parseKeys('["a b","c"]')).toEqual(['a b', 'c']);
  });

  it.each([
    [undefined, 'not JSON'],
    ['x', 'not JSON'],
    ['{}', 'a list of keys'],
    ['[1]', 'a list of keys'],
  ])('refuses %s', (text, message) => {
    expect(() => parseKeys(text)).toThrow(message);
  });
});
