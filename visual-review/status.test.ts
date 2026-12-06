import { describe, expect, it } from 'vitest';
import {
  fingerprint,
  mark,
  MAX_DESCRIPTION,
  readMark,
  shownAt,
  status,
  waitsOnMain,
  approvalOf,
  unticked,
} from './status.ts';
import type { Pull } from './status.ts';

const changed = { kind: 'compared' as const, screens: 3, fingerprint: 'abcdef12' };
const none = { kind: 'compared' as const, screens: 0, fingerprint: '00000000' };
const pull = (over: Partial<Pull> = {}): Pull => ({
  bot: false,
  autoMerge: false,
  approval: 'ticked',
  ...over,
});

describe('status', () => {
  it('passes when nothing changed', () => {
    expect(status({ result: none, pull: pull(), shown: 10 })).toEqual({
      state: 'success',
      description: 'No visual changes',
    });
  });

  it('passes a changed screen once the owner ticked Screens approved, with the mark', () => {
    const s = status({ result: changed, pull: pull(), shown: 10 });
    expect(s).toEqual({
      state: 'success',
      description: '3 screens changed, approved [vr:abcdef12@10]',
    });
  });

  it('passes a ticked change on a PR that merges itself, so the tick is what lets it in', () => {
    const s = status({ result: changed, pull: pull({ autoMerge: true }), shown: 10 });
    expect(s.state).toBe('success');
  });

  it('fails a changed screen while the box is open, asking for the tick', () => {
    const s = status({ result: changed, pull: pull({ approval: 'open' }), shown: 10 });
    expect(s).toEqual({
      state: 'failure',
      description:
        '3 screens changed: tick "Screens approved" in the Checklist once you\'ve looked at them [vr:abcdef12@10]',
    });
  });

  it('fails a changed screen whose description has no box, asking for it', () => {
    const s = status({ result: changed, pull: pull({ approval: 'missing' }), shown: 10 });
    expect(s).toEqual({
      state: 'failure',
      description:
        '3 screens changed: add the "Screens approved" box to the Checklist [vr:abcdef12@10]',
    });
  });

  it('asks for no box when nothing changed', () => {
    for (const approval of ['open', 'missing'] as const) {
      expect(status({ result: none, pull: pull({ approval }), shown: 10 }).state).toBe('success');
    }
  });

  it("asks a bot's PR for no box, and passes it with auto-merge off", () => {
    for (const approval of ['open', 'missing'] as const) {
      const s = status({ result: changed, pull: pull({ bot: true, approval }), shown: 10 });
      expect(s).toEqual({
        state: 'success',
        description: '3 screens changed: see the table [vr:abcdef12@10]',
      });
    }
  });

  it("blocks a change on a bot's PR with auto-merge on, a tick or not", () => {
    for (const approval of ['ticked', 'open'] as const) {
      const s = status({
        result: changed,
        pull: pull({ bot: true, autoMerge: true, approval }),
        shown: 10,
      });
      expect(s.state).toBe('failure');
      expect(s.description).toMatch(/merges itself/);
    }
  });

  it('says one screen, not one screens', () => {
    const s = status({
      result: { ...changed, screens: 1 },
      pull: pull(),
      shown: 10,
    });
    expect(s.description).toMatch(/^1 screen changed/);
  });

  it('says no screens were taken', () => {
    const s = status({
      result: { kind: 'no-shots' },
      pull: pull(),
      shown: 10,
    });
    expect(s).toEqual({ state: 'success', description: 'No screens taken' });
  });

  it('fails when the screenshot job failed, and clips a long name', () => {
    const s = status({
      result: { kind: 'job-failed', job: 'x'.repeat(300) },
      pull: pull(),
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
        shown: 1,
      }),
    ).toEqual({ state: 'pending', description: "Waiting for main's screenshots of 0123456" });
    expect(
      status({
        result: { kind: 'no-reference', base, workflow: 'e2e.yml' },
        pull: pull(),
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
        shown: 1,
      });
    const waiting = status({
      result: { kind: 'waiting', base: '0123456789' },
      pull: pull(),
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

describe('approvalOf', () => {
  it('reads the Screens approved box: ticked, open, or missing', () => {
    expect(approvalOf('## Checklist\n\n- [x] **You:** Screens approved: tick once seen')).toBe(
      'ticked',
    );
    expect(approvalOf('- [X] Screens approved')).toBe('ticked');
    expect(approvalOf('* [ ] **You:** Screens approved')).toBe('open');
    expect(approvalOf('1. [ ] screens approved')).toBe('open');
    expect(approvalOf('> - [x] __You:__ Screens approved')).toBe('ticked');
    expect(approvalOf('- [x] done\n- [x] Screens review: https://claude.ai/artifact/abc')).toBe(
      'missing',
    );
    expect(approvalOf('')).toBe('missing');
    expect(approvalOf(null)).toBe('missing');
    expect(approvalOf(undefined)).toBe('missing');
  });

  it('counts several boxes as ticked only when every one is', () => {
    expect(approvalOf('- [x] Screens approved\n- [ ] Screens approved')).toBe('open');
    expect(approvalOf('- [x] Screens approved\n- [x] Screens approved')).toBe('ticked');
  });

  it("doesn't take words that aren't the box", () => {
    for (const body of [
      'Screens approved',
      '- Screens approved',
      '- [x] Not screens approved',
      '- [x] **You:** look: Screens approved',
      '- [x]Screens approved',
      '- [x] Screens approvedish',
      '<!--\n- [x] Screens approved\n-->',
      '<!-- never closed\n- [x] Screens approved',
      '```\n- [x] Screens approved\n```',
    ]) {
      expect(approvalOf(body)).toBe('missing');
    }
  });

  it('reads a box after a closed comment, and a comment hiding a joined one', () => {
    expect(approvalOf('<!-- note -->\n- [x] Screens approved')).toBe('ticked');
    expect(approvalOf('<!<!---->--\n- [x] Screens approved')).toBe('ticked');
    expect(approvalOf('```\ncode\n```\n- [ ] Screens approved')).toBe('open');
  });
});

describe('unticked', () => {
  it('opens every ticked box and nothing else', () => {
    const body =
      '- [x] done\n- [x] **You:** Screens approved: tick\n- [X] Screens approved\n- [x] other';
    expect(unticked(body)).toBe(
      '- [x] done\n- [ ] **You:** Screens approved: tick\n- [ ] Screens approved\n- [x] other',
    );
  });

  it('leaves a box in a comment or a fence as it is', () => {
    const body =
      '<!--\n- [x] Screens approved\n-->\n```\n- [x] Screens approved\n```\n- [x] Screens approved';
    expect(unticked(body)).toBe(
      '<!--\n- [x] Screens approved\n-->\n```\n- [x] Screens approved\n```\n- [ ] Screens approved',
    );
  });

  it('returns a body with no ticked box unchanged', () => {
    expect(unticked('- [ ] Screens approved')).toBe('- [ ] Screens approved');
    expect(unticked('')).toBe('');
  });
});
