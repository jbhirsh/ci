import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { actionPaths, scriptsIn } from './actions.ts';

describe('actionPaths', () => {
  it('never throws, and each path it finds is written in the text', async () => {
    await fc.assert(
      fc.property(fc.string(), fc.string(), (text, name) => {
        const vars = /^\w+$/.test(name) ? new Map([[name, '/x']]) : new Map<string, string>();
        const unwritten = actionPaths(text, vars).filter(({ token }) => !text.includes(token));
        expect(unwritten).toEqual([]);
      }),
    );
  });
});

describe('scriptsIn', () => {
  it('never throws, and each script it finds is one word', async () => {
    const word = fc.oneof(
      fc.constantFrom('node', '-e', '--import', '#', '\n', ';', '"', 'a/b.mjs', '*.ts', '$x'),
      fc.string(),
    );
    await fc.assert(
      fc.property(fc.array(word), (words) => {
        expect(scriptsIn(words.join(' ')).filter((script) => !/^\S+$/.test(script))).toEqual([]);
      }),
    );
  });
});
