import { describe, expect, it } from 'vitest';
import { literal } from './panels.ts';

describe('literal', () => {
  it('quotes a string so that page code reads it back', () => {
    expect(literal('a "b"\n')).toBe('"a \\"b\\"\\n"');
  });

  it('escapes the line separators JSON leaves raw', () => {
    const text = literal('x\u2028y\u2029z');
    expect(text).toBe('"x\\u2028y\\u2029z"');
    expect(JSON.parse(text)).toBe('x\u2028y\u2029z');
  });
});
