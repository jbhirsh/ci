import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { patched, scan } from './check.ts';

const code = fc.array(
  fc.constantFrom('x();', 'sleep 1', '// sleep 1', 'await new Promise((r) =>', 'setTimeout(r, 5));', ''),
  {
    maxLength: 8,
  },
);

describe('patched and scan', () => {
  it('never throw, and number every added line from its hunk', async () => {
    await fc.assert(
      fc.property(fc.string(), fc.nat(1000), code, (junk, start, text) => {
        patched(junk);
        const patch = [`@@ -1 +${start} @@`, ...text.map((t) => `+${t}`)].join('\n');
        expect(patched(patch).map((l) => l.number)).toEqual(text.map((_, i) => start + i));
      }),
    );
  });

  it('only report lines they were given', async () => {
    await fc.assert(
      fc.property(code, fc.constantFrom('scripts/a.ts', 'a.sh'), (text, file) => {
        const given = text.map((t, i) => ({ number: i + 1, text: t }));
        for (const f of scan(file, given)) expect(f.line).toBeLessThanOrEqual(text.length);
      }),
    );
  });
});
