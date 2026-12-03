import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { fingerprint, hasReviewPage, mark, MAX_DESCRIPTION, readMark, status } from './status.ts';

const login = fc.string({ minLength: 1, maxLength: 39 });
const epoch = fc.integer({ min: 0, max: 99_999_999_999 });
const sha = fc.stringMatching(/^[0-9a-f]{40}$/);

const result = fc.oneof(
  fc.record({
    kind: fc.constant('compared' as const),
    screens: fc.nat({ max: 10_000 }),
    fingerprint: fc.stringMatching(/^[0-9a-f]{8}$/),
  }),
  fc.constant({ kind: 'no-shots' as const }),
  fc.record({ kind: fc.constant('job-failed' as const), job: fc.string() }),
  fc.record({ kind: fc.constant('waiting' as const), base: sha }),
  fc.record({ kind: fc.constant('no-reference' as const), base: sha, workflow: fc.string() }),
);

const pull = fc.record({
  author: login,
  bot: fc.boolean(),
  reviewPage: fc.boolean(),
  autoMerge: fc.option(fc.record({ by: login, at: epoch }), { nil: null }),
});

describe('status, for any facts', () => {
  it('never throws, and always fits a status description', () => {
    fc.assert(
      fc.property(result, pull, login, epoch, (r, p, owner, shown) => {
        const s = status({ result: r, pull: p, owner, shown });
        expect(['success', 'failure', 'pending']).toContain(s.state);
        expect(s.description.length).toBeLessThanOrEqual(MAX_DESCRIPTION);
      }),
    );
  });

  it('never passes a changed screen on a PR that merges itself unless the owner accepted it', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 10_000 }),
        pull,
        login,
        epoch,
        (screens, p, owner, shown) => {
          const s = status({
            result: { kind: 'compared', screens, fingerprint: 'abcdef12' },
            pull: p,
            owner,
            shown,
          });
          const am = p.autoMerge;
          const accepted =
            am !== null && !p.bot && p.author === owner && am.by === owner && am.at > shown;
          if (am && !accepted) expect(s.state).toBe('failure');
          if (s.state === 'success') expect(readMark(s.description)?.hash).toBe('abcdef12');
          if (!p.bot && !p.reviewPage) {
            expect(s.state).toBe('failure');
            expect(readMark(s.description)?.hash).toBe('abcdef12');
          }
        },
      ),
    );
  });
});

describe('fingerprint, for any changes', () => {
  it('is 8 hex digits, the same in any order', () => {
    fc.assert(
      fc.property(fc.array(fc.record({ name: fc.string(), after: fc.string() })), (changes) => {
        const f = fingerprint(changes);
        expect(f).toMatch(/^[0-9a-f]{8}$/);
        expect(fingerprint([...changes].reverse())).toBe(f);
      }),
    );
  });
});

describe('readMark, for any text', () => {
  it('never throws, and reads back any mark at the end', () => {
    fc.assert(
      fc.property(fc.string(), fc.stringMatching(/^[0-9a-f]{8}$/), epoch, (text, hash, shown) => {
        readMark(text);
        expect(readMark(`${text} ${mark(hash, shown)}`)).toEqual({ hash, shown });
      }),
    );
  });
});

describe('hasReviewPage, for any text', () => {
  it('is false for text without the words "screens review"', () => {
    fc.assert(
      fc.property(fc.string(), (text) => {
        fc.pre(!/screens?[ -]review/i.test(text));
        expect(hasReviewPage(`${text}\nhttps://claude.ai/artifact/x`)).toBe(false);
      }),
    );
  });

  it('never throws, and a line with the words, a link and a compare hash always counts', () => {
    fc.assert(
      fc.property(fc.string(), fc.string(), (before, id) => {
        expect(typeof hasReviewPage(before)).toBe('boolean');
        const line = `Screens review: https://claude.ai/artifact/${id.replace(/\W/g, 'x') || 'x'} (compare 0123456789ab)`;
        expect(hasReviewPage(`${before.replace(/\n/g, ' ')}\n${line}`)).toBe(true);
      }),
    );
  });
});
