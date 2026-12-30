import { createRequire } from 'node:module';
import * as fc from 'fast-check';
import type ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { codeOf, commentOnly } from './code.ts';

const api = createRequire(import.meta.url)('typescript') as typeof ts;
/** Words that can't close a comment or start a directive. */
const note = fc.stringMatching(/^[a-z ]{0,30}$/).map((s) => `so ${s}`);
/** The digit keeps a keyword such as `var` from being drawn: no script can declare one. */
const name = fc.stringMatching(/^v[0-9][a-z0-9]{0,5}$/);

describe('for any input', () => {
  it('never throws', async () => {
    const file = fc.constantFrom('a.ts', 'a.tsx', 'a.yml', 'a.css', 'a.txt');
    await fc.assert(
      fc.property(file, fc.string(), (f, text) => {
        expect(() => codeOf(api, f, text)).not.toThrow();
      }),
    );
  });

  it('reads a script the same whatever its comments say', async () => {
    await fc.assert(
      fc.property(name, fc.nat(), note, note, (id, n, one, two) => {
        const code = (text: string) => `// ${text}\nconst ${id} = ${n}; /* ${text} */\n`;
        expect(commentOnly(api, 'a.ts', code(one), code(two))).toBe(true);
      }),
    );
  });

  it('never reads a new number as the same', async () => {
    await fc.assert(
      fc.property(name, fc.nat(), note, (id, n, one) => {
        for (const [file, code] of [
          ['a.ts', (v: number) => `// ${one}\nconst ${id} = ${v};`],
          ['a.yml', (v: number) => `# ${one}\n${id}: ${v}`],
          ['a.css', (v: number) => `/* ${one} */\n.${id} { width: ${v}px }`],
        ] as const) {
          expect(commentOnly(api, file, code(n), code(n + 1))).toBe(false);
        }
      }),
    );
  });
});
