import { describe, expect, it } from 'vitest';
import { parseJsonc } from './jsonc.ts';

describe('parseJsonc, on its edges', () => {
  it('refuses a comment that never ends, saying so', () => {
    expect(() => parseJsonc('{"a": 1 /* never closed')).toThrow('Unterminated comment in JSONC');
    // The slash that opens it is not also the one that closes it.
    expect(() => parseJsonc('/*/ 1')).toThrow('Unterminated comment in JSONC');
    expect(parseJsonc('/**/ 1')).toBe(1);
    expect(parseJsonc('/* a */ /* b */ 2')).toBe(2);
  });
  it('leaves a slash that opens no comment to JSON, which refuses it', () => {
    expect(() => parseJsonc('1 / 2')).toThrow(SyntaxError);
    expect(() => parseJsonc('1 / 2')).not.toThrow('Unterminated');
    expect(() => parseJsonc('1 /x')).not.toThrow('Unterminated');
    expect(() => parseJsonc('{"a": 1} /')).toThrow(SyntaxError);
  });
  it('ends a line comment at its line, and one at the end of the text', () => {
    expect(parseJsonc('{"a": 1} // last')).toEqual({ a: 1 });
    expect(parseJsonc('// first\n{"a": 1 // mid\n}')).toEqual({ a: 1 });
  });
  it('drops a comma before a closing bracket at the end of the text too', () => {
    expect(() => parseJsonc('[1,')).toThrow(SyntaxError);
    expect(parseJsonc('[1, \n ]')).toEqual([1]);
  });
});
