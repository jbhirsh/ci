import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  approvalOf,
  fingerprint,
  isRunState,
  mark,
  marked,
  MAX_DESCRIPTION,
  readMark,
  status,
  unmarked,
} from './status.ts';

const epoch = fc.integer({ min: 0, max: 99_999_999_999 });
const sha = fc.stringMatching(/^[0-9a-f]{40}$/);

const result = fc.oneof(
  fc.record({
    kind: fc.constant('compared' as const),
    screens: fc.nat({ max: 10_000 }),
    fingerprint: fc.stringMatching(/^[0-9a-f]{8}$/),
    main: fc.option(fc.stringMatching(/^[0-9a-f]{8}$/), { nil: undefined }),
  }),
  fc.constant({ kind: 'no-shots' as const }),
  fc.record({ kind: fc.constant('job-failed' as const), job: fc.string() }),
  fc.record({ kind: fc.constant('waiting' as const), base: sha }),
  fc.record({ kind: fc.constant('no-reference' as const), base: sha, workflow: fc.string() }),
);

const pull = fc.record({
  bot: fc.boolean(),
  autoMerge: fc.boolean(),
  approval: fc.constantFrom('ticked' as const, 'open' as const, 'missing' as const),
});

describe('status, for any facts', () => {
  it('never throws, and always fits a status description', async () => {
    await fc.assert(
      fc.property(result, pull, epoch, (r, p, shown) => {
        const s = status({ result: r, pull: p, shown });
        expect(['success', 'failure', 'pending']).toContain(s.state);
        expect(s.description.length).toBeLessThanOrEqual(MAX_DESCRIPTION);
      }),
    );
  });

  it("passes a changed screen only on a bot's PR with auto-merge off, or with the box ticked", async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 1, max: 10_000 }), pull, epoch, (screens, p, shown) => {
        const s = status({
          result: { kind: 'compared', screens, fingerprint: 'abcdef12' },
          pull: p,
          shown,
        });
        const passes = p.bot ? !p.autoMerge : p.approval === 'ticked';
        expect(s.state).toBe(passes ? 'success' : 'failure');
        expect(readMark(s.description)?.hash).toBe('abcdef12');
      }),
    );
  });
});

describe('approvalOf, for any text', () => {
  it('never throws, and reads back a box it writes', async () => {
    await fc.assert(
      fc.property(fc.string(), (text) => {
        expect(['ticked', 'open', 'missing']).toContain(approvalOf(text));
        // An opened comment or fence would hide the box, as it should.
        const plain = text.replace(/[<`]/g, '');
        expect(approvalOf(`${plain}\n- [x] Screens approved`)).not.toBe('missing');
      }),
    );
  });
});

describe('fingerprint, for any changes', () => {
  it('is 8 hex digits, the same in any order', async () => {
    await fc.assert(
      fc.property(fc.array(fc.record({ name: fc.string(), after: fc.string() })), (changes) => {
        const f = fingerprint(changes);
        expect(f).toMatch(/^[0-9a-f]{8}$/);
        expect(fingerprint([...changes].reverse())).toBe(f);
      }),
    );
  });
});

describe('readMark, for any text', () => {
  it('never throws, and reads back any mark at the end', async () => {
    await fc.assert(
      fc.property(fc.string(), fc.stringMatching(/^[0-9a-f]{8}$/), epoch, (text, hash, shown) => {
        readMark(text);
        expect(readMark(`${text} ${mark(hash, shown)}`)).toEqual({ hash, shown });
      }),
    );
  });
});

describe('unmarked and marked', () => {
  const url = 'https://github.com/o/r/actions/runs/1';

  it('hands back the description, whatever it says before its mark', async () => {
    await fc.assert(
      fc.property(
        fc.string(),
        fc.stringMatching(/^[0-9a-f]{8}$/),
        fc.nat(999_999_999),
        fc.boolean(),
        fc.option(fc.stringMatching(/^[0-9a-f]{8}$/), { nil: undefined }),
        (text, hash, shown, tickOnly, main) => {
          const full = `${text} ${mark(hash, shown, tickOnly, main)}`;
          const sent = unmarked(full, url);
          expect(sent.description).toBe(text);
          expect(marked(sent)).toBe(full);
          expect(readMark(full)?.main).toBe(main);
        },
      ),
    );
  });

  it('never throws, and leaves a markless description as it was', async () => {
    await fc.assert(
      fc.property(fc.string(), fc.option(fc.string()), (description, target_url) => {
        const read = marked({ description, target_url });
        expect(read.startsWith(description)).toBe(true);
        if (readMark(description) === null) expect(unmarked(description, url).target_url.startsWith(url)).toBe(true);
      }),
    );
  });

  it('reads only a whole mark at the end of the link', () => {
    const read = (hash: string) => marked({ description: 'x', target_url: `${url}#vr:${hash}` });
    expect(read('0123abcd@12+t')).toBe('x [vr:0123abcd@12+t]');
    for (const not of ['0@12', 'ghijklmn@12', '0123abcd@now', '0123abcd@12 and more']) expect(read(not)).toBe('x');
  });

  it('knows a run’s state from a verdict', () => {
    expect(isRunState('Screenshots: taking them')).toBe(true);
    for (const verdict of ['No screenshots: visual failed', 'No visual changes', '', null, undefined]) {
      expect(isRunState(verdict)).toBe(false);
    }
  });
});
