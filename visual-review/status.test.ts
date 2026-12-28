import { describe, expect, it } from 'vitest';
import {
  blanked,
  isBoxLine,
  tickedBoxes,
  OWNER_LABELS,
  approvalsOpened,
  tickStatus,
  fingerprint,
  mark,
  MAX_DESCRIPTION,
  readMark,
  shownAt,
  status,
  waitsOnMain,
  approvalOf,
  approvedSame,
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
      description: '3 screens changed, approved [vr:abcdef12@10+t]',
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
        '3 screens changed: tick "Screens approved" in the Checklist once you\'ve looked at them [vr:abcdef12@10+t]',
    });
  });

  it('fails a changed screen whose description has no box, asking for it', () => {
    const s = status({ result: changed, pull: pull({ approval: 'missing' }), shown: 10 });
    expect(s).toEqual({
      state: 'failure',
      description: '3 screens changed: add the "Screens approved" box to the Checklist [vr:abcdef12@10+t]',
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
      waitsOnMain({ state: 'failure', description: 'Main has no screenshots of 0123456: re-run that job' }, '0123456'),
    ).toBe(true);
    expect(waitsOnMain(waiting, 'fedcba9')).toBe(false);
    expect(waitsOnMain(failed('fedcba9876'), '0123456')).toBe(false);
    expect(waitsOnMain({ state: 'failure', description: 'No screenshots: e2e failed' }, '0123456')).toBe(false);
    expect(waitsOnMain({ state: 'success', description: 'No visual changes' }, '0123456')).toBe(false);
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
    expect(approvalOf('## Checklist\n\n- [x] **You:** Screens approved: tick once seen')).toBe('ticked');
    expect(approvalOf('- [X] Screens approved')).toBe('ticked');
    expect(approvalOf('* [ ] **You:** Screens approved')).toBe('open');
    expect(approvalOf('1. [ ] screens approved')).toBe('open');
    expect(approvalOf('> - [x] __You:__ Screens approved')).toBe('ticked');
    expect(approvalOf('- [x] done\n- [x] Screens review: https://claude.ai/artifact/abc')).toBe('missing');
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
    const body = '- [x] done\n- [x] **You:** Screens approved: tick\n- [X] Screens approved\n- [x] other';
    expect(unticked(body)).toBe(
      '- [x] done\n- [ ] **You:** Screens approved: tick\n- [ ] Screens approved\n- [x] other',
    );
  });

  it('leaves a box in a comment or a fence as it is', () => {
    const body = '<!--\n- [x] Screens approved\n-->\n```\n- [x] Screens approved\n```\n- [x] Screens approved';
    expect(unticked(body)).toBe(
      '<!--\n- [x] Screens approved\n-->\n```\n- [x] Screens approved\n```\n- [ ] Screens approved',
    );
  });

  it('returns a body with no ticked box unchanged', () => {
    expect(unticked('- [ ] Screens approved')).toBe('- [ ] Screens approved');
    expect(unticked('')).toBe('');
  });
});

describe('status, with what the coverage check asks', () => {
  const need = { blocked: null, what: 'GIF in place', hash: 'c0ffee00' };
  const blocked = (text: string) => ({ ...need, blocked: text });

  it('is unchanged when the check asks nothing', () => {
    expect(status({ result: none, pull: pull({ coverage: undefined }), shown: 10 }).description).toBe(
      'No visual changes',
    );
  });

  it('fails a PR that adds no screen change but lacks its GIF, marked with its own hash', () => {
    const s = status({
      result: none,
      pull: pull({ coverage: blocked('new: /x has no GIF (no scenario)') }),
      shown: 10,
    });
    expect(s).toEqual({
      state: 'failure',
      description: 'new: /x has no GIF (no scenario) [vr:c0ffee00@10]',
    });
  });

  it('passes with the line saying what was approved, still marked', () => {
    expect(status({ result: none, pull: pull({ coverage: need }), shown: 10 })).toEqual({
      state: 'success',
      description: 'GIF in place [vr:c0ffee00@10]',
    });
  });

  it('asks for the screens tick first, then for the coverage one', () => {
    const open = pull({ approval: 'open', coverage: blocked('x') });
    expect(status({ result: changed, pull: open, shown: 10 }).description).toContain('tick "Screens approved"');
    const ok = pull({ coverage: blocked('2 new exceptions: tick "New exceptions approved"') });
    expect(status({ result: changed, pull: ok, shown: 10 })).toEqual({
      state: 'failure',
      description: '2 new exceptions: tick "New exceptions approved" [vr:abcdef12@10]',
    });
  });

  it('passes both once both are approved, with the screens fingerprint in the mark', () => {
    expect(status({ result: changed, pull: pull({ coverage: need }), shown: 10 })).toEqual({
      state: 'success',
      description: '3 screens changed, approved; GIF in place [vr:abcdef12@10]',
    });
  });

  it('cuts a long failure to fit with its mark', () => {
    const s = status({
      result: none,
      pull: pull({ coverage: blocked('x'.repeat(300)) }),
      shown: 10,
    });
    expect(s.description.length).toBeLessThanOrEqual(MAX_DESCRIPTION);
    expect(s.description.endsWith(' [vr:c0ffee00@10]')).toBe(true);
    expect(s.description).toContain('…');
  });

  it('asks what the check asks of a PR whose run took no shots', () => {
    expect(status({ result: { kind: 'no-shots' }, pull: pull({ coverage: need }), shown: 10 })).toEqual({
      state: 'success',
      description: 'GIF in place [vr:c0ffee00@10]',
    });
  });

  it('asks nothing of a bot PR, which has no owner boxes', () => {
    expect(status({ result: none, pull: pull({ bot: true, coverage: blocked('x') }), shown: 10 })).toEqual({
      state: 'success',
      description: 'No visual changes',
    });
  });
});

describe('unticked, every owner box', () => {
  it('opens Screens approved, New exceptions approved and No GIF needed, and nothing else', () => {
    const body = [
      '- [x] **You:** Screens approved',
      '- [X] **You:** New exceptions approved',
      '- [x] **You:** No GIF needed: colour only',
      '- [x] Screens review: link',
    ].join('\n');
    expect(unticked(body)).toBe(
      [
        '- [ ] **You:** Screens approved',
        '- [ ] **You:** New exceptions approved',
        '- [ ] **You:** No GIF needed: colour only',
        '- [x] Screens review: link',
      ].join('\n'),
    );
  });
});

describe('approvedSame', () => {
  const now = { ...changed, main: '12345678' };
  const was = (description: string, state = 'success') => ({ state, description });

  it("takes the same screens' pictures, the PR's and main's, approved", () => {
    expect(approvedSame(was('3 screens changed, approved [vr:abcdef12@10+t~12345678]'), now)).toBe(true);
    expect(approvedSame(was('1 screen changed, approved; GIF in place [vr:abcdef12@10~12345678]'), now)).toBe(true);
  });

  it.each([
    ['nothing before', null, now],
    ['a status that failed', was('3 screens changed, approved [vr:abcdef12@10+t~12345678]', 'failure'), now],
    ["a bot's PR, which nobody approved", was('3 screens changed: see the table [vr:abcdef12@10~12345678]'), now],
    ['another picture', was('3 screens changed, approved [vr:abcdef13@10+t~12345678]'), now],
    ["another picture of main's", was('3 screens changed, approved [vr:abcdef12@10+t~12345679]'), now],
    ["a mark without main's", was('3 screens changed, approved [vr:abcdef12@10+t]'), changed],
    ['no mark', was('3 screens changed, approved'), now],
    ['no pictures now', was('3 screens changed, approved [vr:abcdef12@10+t~12345678]'), { kind: 'no-shots' as const }],
  ])('refuses %s', (_, before, result) => {
    expect(approvedSame(before, result)).toBe(false);
  });
});

describe('tickStatus', () => {
  it("keeps main's pictures in the mark", () => {
    const st = tickStatus('1 screen changed: tick it [vr:abcdef12@10+t~12345678]', '- [x] Screens approved');
    expect(st?.description).toBe('1 screen changed, approved [vr:abcdef12@10+t~12345678]');
  });

  const box = (mark: string) => `- [${mark}] **You:** Screens approved`;
  const open = '3 screens changed: tick "Screens approved" [vr:abcdef12@10+t]';

  it('passes a tick and fails an untick, keeping the screens, fingerprint and time', () => {
    expect(tickStatus(open, box('x'))).toEqual({
      state: 'success',
      description: '3 screens changed, approved [vr:abcdef12@10+t]',
    });
    const back = tickStatus('1 screen changed, approved [vr:abcdef12@10+t]', box(' '));
    expect(back?.state).toBe('failure');
    expect(back?.description).toMatch(/^1 screen changed: tick .* \[vr:abcdef12@10\+t\]$/);
  });

  it('answers nothing from a status without the box-only mark', () => {
    for (const previous of [
      null,
      'No visual changes',
      '3 screens changed: tick "Screens approved" [vr:abcdef12@10]',
      '3 screens changed: see the table [vr:abcdef12@10]',
      'GIF in place [vr:c0ffee00@10+t]',
    ]) {
      expect(tickStatus(previous, box('x'))).toBeNull();
    }
  });

  it('marks no status a tick alone can answer where coverage or a bot is involved', () => {
    const coverage = { blocked: null, what: 'GIF in place', hash: 'c0ffee00' };
    for (const p of [pull({ coverage }), pull({ bot: true })]) {
      expect(status({ result: changed, pull: p, shown: 10 }).description).not.toContain('+t');
    }
  });

  it('opens only the Screens approved boxes', () => {
    const body = `${box('x')}\n- [x] **You:** No GIF needed: still`;
    expect(approvalsOpened(body)).toBe(`${box(' ')}\n- [x] **You:** No GIF needed: still`);
  });
});

describe('blanked, on code and comments', () => {
  const kept = (text: string) => expect(blanked(text)).toBe(text);

  it('blanks a comment or a fence and keeps what follows it', () => {
    expect(blanked('a <!-- b\nc --> d')).toBe('a       \n      d');
    expect(blanked('<!-- -->x')).toBe('        x');
    expect(blanked('a <!-- b')).toBe('a       ');
    expect(blanked('```\nab\n```\nx')).toBe('   \n  \n   \nx');
    expect(blanked('````\nab\n```x').endsWith('x')).toBe(true);
  });

  it('reads backticks that open no fence or span as text', () => {
    for (const text of ['``` never closed', 'a ` b', '``\nx\n``', '` a\n`']) kept(text);
    expect(blanked('``` <!-- x -->')).toBe('``` ' + ' '.repeat(10));
  });

  it('skips an inline span only to a run as long, on its own line', () => {
    kept('`<!--` a');
    kept('``a ` <!-- ``');
    kept('x `<!--` y\nz');
    // the run on the next line closes nothing, so the comment is one
    expect(blanked('` <!-- a\n`')).toBe('`       \n ');
    // a longer run is no close
    expect(blanked('` ``<!--')).toBe('` ``    ');
    // the last line has no newline to end the span at
    kept('`ab<!--`');
  });
});

describe('blanked, where a span ends', () => {
  it('reads two backticks before a later fence as a span, not a fence', () => {
    expect(blanked('` <!-- a --> ```')).toBe('`            ```');
  });

  it('closes a span with a run of the same length, and goes on after it', () => {
    expect(blanked('``<!--``')).toBe('``<!--``');
    expect(blanked('`a` <!-- `')).toBe('`a` ' + ' '.repeat(6));
  });
});

describe('the owner boxes', () => {
  it('has a line of its own for each label, and counts every one of them', () => {
    const lines = OWNER_LABELS.map((label) => `- [x] **You:** ${label}`);
    for (const [i, label] of OWNER_LABELS.entries()) {
      expect(lines.map((line) => isBoxLine(line, label))).toEqual(lines.map((_, j) => i === j));
    }
    expect(tickedBoxes(lines.join('\n'))).toBe(OWNER_LABELS.length);
  });

  it.each([
    '- [ ] Screens approved',
    '* [x] Screens approved',
    '+ [X] screens approved: seen',
    '1. [ ] Screens approved',
    '12) [ ] Screens approved',
    '>  - [ ] Screens approved',
    '\t-  [ ]  **You:**  Screens approved',
    '- [ ] You:Screens approved',
    '- [ ] *you:*\t**Screens approved**',
    '- [ ] **Screens approved**',
  ])('reads %j as a box', (line) => {
    expect(isBoxLine(line, 'Screens approved')).toBe(true);
  });

  it.each([
    'see - [ ] Screens approved',
    '-[ ] Screens approved',
    '- [] Screens approved',
    '- [y] Screens approved',
    '- [ ]Screens approved',
    '- [ ] We: Screens approved',
    '- [ ] not Screens approved',
    '- [ ] Screens approvedly',
    'a. [ ] Screens approved',
    '. [ ] Screens approved',
  ])('reads %j as no box', (line) => {
    expect(isBoxLine(line, 'Screens approved')).toBe(false);
  });
});

describe('the Slow tests approved box', () => {
  const body = '- [x] **You:** Screens approved\n- [x] **You:** Slow tests approved';

  it('is counted and read under its own label', () => {
    expect(tickedBoxes(body)).toBe(2);
    expect(approvalOf(body, 'Slow tests approved')).toBe('ticked');
    expect(approvalOf('- [ ] **You:** Slow tests approved', 'Slow tests approved')).toBe('open');
    expect(approvalOf('- [x] **You:** Screens approved', 'Slow tests approved')).toBe('missing');
  });

  it('keeps Screens approved too when asked', () => {
    const all = `${body}\n- [x] **You:** No GIF needed`;
    expect(unticked(all, true)).toBe(`${body}\n- [ ] **You:** No GIF needed`);
  });

  it('keeps its tick when a new head opens the others', () => {
    expect(unticked(body)).toBe('- [ ] **You:** Screens approved\n- [x] **You:** Slow tests approved');
  });
});

describe('tickedBoxes of one label', () => {
  it('counts only its own', () => {
    const body = '- [x] **You:** Screens approved\n- [ ] **You:** Slow tests approved';
    expect(tickedBoxes(body, 'Screens approved')).toBe(1);
    expect(tickedBoxes(body, 'Slow tests approved')).toBe(0);
  });
});
