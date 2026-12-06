import { describe, expect, it } from 'vitest';
import {
  fingerprint,
  mark,
  MAX_DESCRIPTION,
  readMark,
  shownAt,
  status,
  waitsOnMain,
  hasReviewPage,
} from './status.ts';
import type { Pull } from './status.ts';

const OWNER = 'jbhirsh';
const changed = { kind: 'compared' as const, screens: 3, fingerprint: 'abcdef12' };
const none = { kind: 'compared' as const, screens: 0, fingerprint: '00000000' };
const pull = (over: Partial<Pull> = {}) => ({
  author: OWNER,
  bot: false,
  autoMerge: null,
  reviewPage: true,
  ...over,
});

describe('status', () => {
  it('passes when nothing changed', () => {
    expect(status({ result: none, pull: pull(), owner: OWNER, shown: 10 })).toEqual({
      state: 'success',
      description: 'No visual changes',
    });
  });

  it('passes a change a person will merge, with the mark', () => {
    const s = status({ result: changed, pull: pull(), owner: OWNER, shown: 10 });
    expect(s.state).toBe('success');
    expect(s.description).toBe('3 screens changed: see the table [vr:abcdef12@10]');
  });

  it('fails a changed screen until the description has the screens review line', () => {
    const s = status({
      result: changed,
      pull: pull({ reviewPage: false }),
      owner: OWNER,
      shown: 10,
    });
    expect(s).toEqual({
      state: 'failure',
      description:
        '3 screens changed: add "Screens review: <link> (compare <hash>)", the hash from mock-check [vr:abcdef12@10]',
    });
  });

  it('fails without the line even when the owner accepted by auto-merge', () => {
    const s = status({
      result: changed,
      pull: pull({ reviewPage: false, autoMerge: { by: OWNER, at: 99 } }),
      owner: OWNER,
      shown: 10,
    });
    expect(s.state).toBe('failure');
    expect(s.description).toMatch(/Screens review/);
  });

  it("asks a bot's PR for no screens review line", () => {
    const s = status({
      result: changed,
      pull: pull({ bot: true, reviewPage: false }),
      owner: OWNER,
      shown: 10,
    });
    expect(s.state).toBe('success');
  });

  it('asks for no line when nothing changed', () => {
    const s = status({ result: none, pull: pull({ reviewPage: false }), owner: OWNER, shown: 10 });
    expect(s.state).toBe('success');
  });

  it("blocks a change on a bot's PR with auto-merge on, whoever turned it on", () => {
    for (const by of [OWNER, 'github-actions[bot]']) {
      const s = status({
        result: changed,
        pull: pull({ author: 'dependabot[bot]', bot: true, autoMerge: { by, at: 99 } }),
        owner: OWNER,
        shown: 10,
      });
      expect(s.state).toBe('failure');
      expect(s.description).toMatch(/merges itself/);
    }
  });

  it("blocks a bot/* branch's PR even though the owner opened it", () => {
    const s = status({
      result: changed,
      pull: pull({ bot: true, autoMerge: { by: OWNER, at: 99 } }),
      owner: OWNER,
      shown: 10,
    });
    expect(s.state).toBe('failure');
  });

  it("blocks auto-merge turned on by someone else on the owner's PR", () => {
    const s = status({
      result: changed,
      pull: pull({ autoMerge: { by: 'github-actions[bot]', at: 99 } }),
      owner: OWNER,
      shown: 10,
    });
    expect(s.state).toBe('failure');
  });

  it('accepts auto-merge the owner turned on after the result was shown', () => {
    const s = status({
      result: changed,
      pull: pull({ autoMerge: { by: OWNER, at: 11 } }),
      owner: OWNER,
      shown: 10,
    });
    expect(s).toEqual({
      state: 'success',
      description: '3 screens changed, accepted by turning on auto-merge [vr:abcdef12@10]',
    });
  });

  it('blocks auto-merge turned on before the result was shown, a tie included', () => {
    for (const at of [9, 10]) {
      const s = status({
        result: changed,
        pull: pull({ autoMerge: { by: OWNER, at } }),
        owner: OWNER,
        shown: 10,
      });
      expect(s.state).toBe('failure');
      expect(s.description).toMatch(/turn it off and on to accept/);
    }
  });

  it('says one screen, not one screens', () => {
    const s = status({
      result: { ...changed, screens: 1 },
      pull: pull(),
      owner: OWNER,
      shown: 10,
    });
    expect(s.description).toMatch(/^1 screen changed/);
  });

  it('says no screens were taken', () => {
    const s = status({
      result: { kind: 'no-shots' },
      pull: pull(),
      owner: OWNER,
      shown: 10,
    });
    expect(s).toEqual({ state: 'success', description: 'No screens taken' });
  });

  it('fails when the screenshot job failed, and clips a long name', () => {
    const s = status({
      result: { kind: 'job-failed', job: 'x'.repeat(300) },
      pull: pull(),
      owner: OWNER,
      shown: 10,
    });
    expect(s.state).toBe('failure');
    expect(s.description.length).toBe(MAX_DESCRIPTION);
  });

  it("waits for main's run, and fails when it has no screenshots", () => {
    const base = '0123456789abcdef';
    expect(
      status({
        result: { kind: 'waiting', base },
        pull: pull(),
        owner: OWNER,
        shown: 1,
      }),
    ).toEqual({ state: 'pending', description: "Waiting for main's screenshots of 0123456" });
    expect(
      status({
        result: { kind: 'no-reference', base, workflow: 'e2e.yml' },
        pull: pull(),
        owner: OWNER,
        shown: 1,
      }),
    ).toEqual({
      state: 'failure',
      description:
        "Main has no screenshots of 0123456: run e2e.yml by hand (Actions → Run workflow) while main is at 0123456, or update this PR's branch",
    });
  });

  it("knows a status that waits on main's shots of a commit, or failed for want of them", () => {
    const failed = (base: string) =>
      status({
        result: { kind: 'no-reference', base, workflow: 'e2e.yml' },
        pull: pull(),
        owner: OWNER,
        shown: 1,
      });
    const waiting = status({
      result: { kind: 'waiting', base: '0123456789' },
      pull: pull(),
      owner: OWNER,
      shown: 1,
    });
    expect(waitsOnMain(waiting, '0123456')).toBe(true);
    expect(waitsOnMain(failed('0123456789'), '0123456')).toBe(true);
    // Before the fix was named in it.
    expect(
      waitsOnMain(
        { state: 'failure', description: 'Main has no screenshots of 0123456: re-run that job' },
        '0123456',
      ),
    ).toBe(true);
    expect(waitsOnMain(waiting, 'fedcba9')).toBe(false);
    expect(waitsOnMain(failed('fedcba9876'), '0123456')).toBe(false);
    expect(
      waitsOnMain({ state: 'failure', description: 'No screenshots: e2e failed' }, '0123456'),
    ).toBe(false);
    expect(waitsOnMain({ state: 'success', description: 'No visual changes' }, '0123456')).toBe(
      false,
    );
    expect(waitsOnMain(null, '0123456')).toBe(false);
  });
});

describe('status, a new screen with no phone shot', () => {
  it('fails, naming the screen and how many more', () => {
    const st = status({
      result: { ...changed, noPhone: ['score-taboo', 'score-hearts'] },
      pull: pull(),
      owner: OWNER,
      shown: 10,
    });
    expect(st.state).toBe('failure');
    expect(st.description).toBe(
      'No phone shot of score-taboo and 1 more new screens: take each new screen on a phone too',
    );
  });
});

describe('status, a shot taller than one screen', () => {
  it('fails, even with a review page, naming the file', () => {
    const st = status({
      result: { ...changed, tall: ['home-grid-whole.png'] },
      pull: pull(),
      owner: OWNER,
      shown: 10,
    });
    expect(st.state).toBe('failure');
    expect(st.description).toBe(
      'home-grid-whole.png is taller than one screen: capture one screen, not the whole page',
    );
  });
  it('counts the others', () => {
    const st = status({
      result: { ...changed, tall: ['a.png', 'b.png', 'c.png'] },
      pull: pull({ bot: true }),
      owner: OWNER,
      shown: 10,
    });
    expect(st.description).toContain('a.png and 2 more are taller');
  });
});

describe('fingerprint', () => {
  it('ignores order and tells different changes apart', () => {
    const a = { name: 'a.png', after: '11' };
    const b = { name: 'b.png', after: '' };
    expect(fingerprint([a, b])).toBe(fingerprint([b, a]));
    expect(fingerprint([a])).not.toBe(fingerprint([{ ...a, after: '12' }]));
    expect(fingerprint([a])).toMatch(/^[0-9a-f]{8}$/);
  });
});

describe('mark and readMark', () => {
  it('read back what they wrote, and nothing else', () => {
    expect(readMark(`x ${mark('abcdef12', 42.7)}`)).toEqual({ hash: 'abcdef12', shown: 42 });
    expect(readMark('No visual changes')).toBeNull();
    expect(readMark(null)).toBeNull();
    expect(readMark('[vr:ABCDEF12@1]')).toBeNull();
  });
});

describe('shownAt', () => {
  it('keeps the time for the same fingerprint, and starts again for a new one', () => {
    const previous = `3 screens changed ${mark('abcdef12', 5)}`;
    expect(shownAt('abcdef12', previous, 100)).toBe(5);
    expect(shownAt('12345678', previous, 100)).toBe(100);
    expect(shownAt('abcdef12', undefined, 100)).toBe(100);
  });
});

describe('hasReviewPage', () => {
  it('wants a screens review line with a Claude artifact link', () => {
    for (const body of [
      'Screens review: https://claude.ai/artifact/TeX9k3LQtfGN44pbR58HQE (compare 0123456789ab)',
      '- [x] screens review: [page](https://claude.ai/code/artifact/d7cab4a8-6407-4a3b-b605-1817956968db) (compare 0123456789ab)',
      'Intro\n\n**Screens-review** https://claude.ai/artifact/abc (compare 0123456789ab)',
    ]) {
      expect(hasReviewPage(body)).toBe(true);
    }
  });

  it('reads a line after a closed comment, and a comment hiding a joined one', () => {
    expect(
      hasReviewPage(
        '<!-- note -->\nScreens review: https://claude.ai/artifact/abc (compare 0123456789ab)',
      ),
    ).toBe(true);
    expect(
      hasReviewPage(
        '<!<!---->--\nScreens review: https://claude.ai/artifact/abc (compare 0123456789ab)',
      ),
    ).toBe(true);
  });

  it("doesn't take the plan's page, a bare link, or the words alone", () => {
    for (const body of [
      'Plan: https://claude.ai/artifact/abc',
      'Screens review: done',
      'Screens review: https://claude.ai/artifact/abc',
      'Screens review: https://claude.ai/artifact/abc (compare 123)',
      'Screens review: https://claude.ai/artifact/abc (compare 0123456789AB)',
      'Screens review: https://example.com/artifact/abc',
      'Screens review:\nhttps://claude.ai/artifact/abc',
      '- [ ] Screens review: https://claude.ai/artifact/abc',
      'Plan (not screens review): https://claude.ai/artifact/abc',
      'Screens review: https://evil.example/?u=https://claude.ai/artifact/abc',
      '<!--\nScreens review: https://claude.ai/artifact/abc\n-->',
      '```\nScreens review: https://claude.ai/artifact/abc\n```',
      '<!-- never closed\nScreens review: https://claude.ai/artifact/abc',
      '',
      null,
      undefined,
    ]) {
      expect(hasReviewPage(body)).toBe(false);
    }
  });
});
