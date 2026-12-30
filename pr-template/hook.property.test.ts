import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { pushOf } from './hook.ts';
import { apiCall, split, words } from './command-line.ts';

// A command line is whatever the agent typed: build it from the pieces the
// parsers treat specially.
const piece = fc.constantFrom(
  "'",
  '"',
  '\\',
  '$',
  '`',
  ';',
  '&&',
  '||',
  '|',
  '\n',
  ' ',
  '<<EOF\nbody\nEOF',
  '<<-"X"',
  'gh api',
  'git push',
  '-X PATCH',
  '-f body=',
  '--input -',
  'repos/o/r/pulls',
  'a',
);
const line = fc.array(piece, { maxLength: 24 }).map((parts) => parts.join(''));

describe('the command parsers, for any input', () => {
  it('never throw', async () => {
    await fc.assert(
      fc.property(line, (text) => {
        expect(() => {
          words(text);
          split(text);
          apiCall(text, null, () => null);
          pushOf(text);
        }).not.toThrow();
      }),
    );
  });

  it('give simple commands that are trimmed and not empty', async () => {
    await fc.assert(
      fc.property(line, (text) => {
        for (const command of split(text).commands) {
          expect(command).toBe(command.trim());
          expect(command).not.toBe('');
        }
      }),
    );
  });

  it('read back a single-quoted word as it was written', async () => {
    await fc.assert(
      fc.property(
        fc.string().filter((s) => !s.includes("'")),
        (text) => {
          expect(words(`x '${text}'`)).toEqual([
            { text: 'x', dynamic: false },
            { text, dynamic: false },
          ]);
        },
      ),
    );
  });

  it('reads the same push with any redirection added (ci#237)', async () => {
    const redirect = fc.constantFrom('2>&1', '>out.log', '2>/dev/null', '&>out.log', '>> log');
    await fc.assert(
      fc.property(fc.constantFrom('', 'origin', 'origin HEAD', 'origin feature'), redirect, (args, r) => {
        expect(pushOf(`git push ${args} ${r}`)).toEqual(pushOf(`git push ${args}`));
      }),
    );
  });
});
