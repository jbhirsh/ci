import { describe, expect, it } from 'vitest';
import { stringsOf } from './coverage.ts';

describe('stringsOf: a regular expression with a slash in a class', () => {
  it('reads to the slash that closes it, not the one inside its class', () => {
    const got = stringsOf('x = /[a/"]/; y = "visible text"');
    expect([...got]).toEqual(['visible text']);
  });

  it('reads the class closed, so a slash after it ends the expression', () => {
    expect([...stringsOf('x = /[a]/; y = "visible text"')]).toEqual(['visible text']);
    expect([...stringsOf('x = /[a]b[/]/; y = "visible text"')]).toEqual(['visible text']);
  });
});
