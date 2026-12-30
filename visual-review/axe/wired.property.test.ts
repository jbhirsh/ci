import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { code, shooters } from './wired.ts';

describe('what wired reads out of app source', () => {
  it('never throws on any text', async () => {
    await fc.assert(
      fc.property(fc.string(), (text) => {
        expect(() => shooters(code(text))).not.toThrow();
      }),
    );
  });

  it('only names functions the text defines', async () => {
    await fc.assert(
      fc.property(fc.string(), (text) => {
        expect([...shooters(text)].filter((name) => !text.includes(name))).toEqual([]);
      }),
    );
  });

  it('finds a helper that shoots, whatever surrounds it and even with no closing brace', async () => {
    await fc.assert(
      fc.property(
        fc.stringMatching(/^[a-z]{1,8}$/),
        fc.constantFrom('', '\n}\n', '\n'),
        fc.string({ maxLength: 20 }).filter((s) => !s.includes('\n}')),
        (name, close, before) => {
          const text = `${before}\nexport async function ${name}(page) {\n  await expect(page).toHaveScreenshot('a');${close}`;
          expect(shooters(text)).toContain(name);
        },
      ),
    );
  });

  it('drops a comment, so a call named in one is no call', async () => {
    await fc.assert(
      fc.property(fc.stringMatching(/^[a-z ]{0,20}$/), (words) => {
        expect(code(`// axeAfterEach(test) ${words}\n`)).not.toContain('axeAfterEach');
        expect(code(`/* axeAfterEach(test)\n ${words} */`)).not.toContain('axeAfterEach');
      }),
    );
  });
});
