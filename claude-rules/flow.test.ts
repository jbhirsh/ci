import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { approve, checklist, command, flowDir, isApproved, realIo, type Io } from './flow.ts';
import { parseSteps, STEP_NAMES } from './steps.ts';

const steps = STEP_NAMES.map((name, i) => ({ n: i + 1, name }));
const none = { issueExists: false, planComment: false, approved: false };

describe('checklist', () => {
  it('marks the first step not done and leaves the rest open', () => {
    const lines = checklist(steps, none, { screens: true, bugfix: false }).split('\n');
    expect(lines).toHaveLength(13);
    expect(lines[0]).toBe('✱ 1 Ticket');
    expect(lines[1]).toBe('○ 2 Draft plan');
  });
  it('ticks what GitHub and the approval show', () => {
    const out = checklist(
      steps,
      { issueExists: true, planComment: true, approved: true },
      { screens: true, bugfix: false },
    );
    expect(out).toContain('✓ 1 Ticket');
    expect(out).toContain('✓ 6 Approval');
    expect(out).toContain('✓ 7 Plan comment');
    expect(out).toContain('✱ 2 Draft plan');
  });
  it('drops the screen steps without --screens, and steps 1 to 8 for a bug fix', () => {
    const noScreens = checklist(steps, none, { screens: false, bugfix: false });
    expect(noScreens).not.toContain('Mockups');
    expect(noScreens).not.toContain('Screens review');
    expect(checklist(steps, none, { screens: false, bugfix: true }).split('\n')).toEqual([
      '✱ 9 Code review',
      '○ 11 Open PR',
      '○ 12 Green',
      '○ 13 Ready',
    ]);
  });
});

describe('approval record', () => {
  it('is false until approve writes the message id', () => {
    const dir = mkdtempSync(join(tmpdir(), 'flow-'));
    expect(isApproved('jbhirsh/ci', '320', dir)).toBe(false);
    approve('jbhirsh/ci', '320', 'cmsg_1', dir);
    expect(isApproved('jbhirsh/ci', '320', dir)).toBe(true);
    expect(isApproved('jbhirsh/ci', '321', dir)).toBe(false);
  });
  it('keeps its files under FLOW_DIR, else the home folder', () => {
    expect(flowDir({ FLOW_DIR: '/x' } as NodeJS.ProcessEnv)).toBe('/x');
    expect(flowDir({} as NodeJS.ProcessEnv)).toMatch(/\.claude\/flow$/);
  });
});

describe('command', () => {
  const rules = steps.map((s) => `- **Step ${s.n} · ${s.name}.** text`).join('\n');
  const io = (comments: { body: string }[] = []): Io & { routes: string[] } => {
    const routes: string[] = [];
    return {
      routes,
      gh: (r) => (routes.push(r), comments),
      rules: () => rules,
      dir: mkdtempSync(join(tmpdir(), 'cmd-')),
    };
  };
  const usage = /^usage: flow\.ts checklist .* \| approve /;

  it('prints the checklist, reading the issue comments, and saves the active issue', () => {
    const i = io([{ body: '# Plan (current)\nx' }]);
    const r = command(['checklist', 'o/r', '7', '--screens'], i);
    expect(r.code).toBe(0);
    expect(r.out.split('\n')).toHaveLength(13);
    expect(r.out).toContain('✓ 1 Ticket');
    expect(r.out).toContain('✓ 7 Plan comment');
    expect(i.routes).toEqual(['repos/o/r/issues/7/comments?per_page=100']);
    expect(readFileSync(join(i.dir, 'active.json'), 'utf8')).toBe('{"repo":"o/r","issue":"7"}\n');
  });
  it('ticks the Plan comment when only one of several comments is the plan', () => {
    const out = command(
      ['checklist', 'o/r', '7'],
      io([{ body: 'hi' }, { body: '# Plan (current)' }]),
    ).out;
    expect(out).toContain('✓ 7 Plan comment');
  });
  it('passes --bugfix and leaves a plan comment that is not the plan unticked', () => {
    const r = command(['checklist', 'o/r', '7', '--bugfix'], io([{ body: 'plan' }]));
    expect(r.out.split('\n')).toEqual([
      '✱ 9 Code review',
      '○ 11 Open PR',
      '○ 12 Green',
      '○ 13 Ready',
    ]);
  });
  it('records an approval', () => {
    const i = io();
    const r = command(['approve', 'o/r', '7', '--message', 'cmsg_1'], i);
    expect(r).toEqual({ code: 0, out: `recorded: ${join(i.dir, 'o-r-7.json')}` });
    expect(isApproved('o/r', '7', i.dir)).toBe(true);
    expect(command(['checklist', 'o/r', '7'], i).out).toContain('✓ 6 Approval');
  });
  it('says the usage for a missing message or a command it does not know', () => {
    expect(command(['approve', 'o/r', '7'], io())).toEqual({
      code: 2,
      out: expect.stringMatching(usage),
    });
    expect(command(['approve', 'o/r', '7', '--message'], io()).code).toBe(2);
    expect(command(['approve', 'o/r', '7', 'cmsg_1'], io()).code).toBe(2);
    const i = io();
    expect(command(['bogus', 'o/r', '7'], i).code).toBe(2);
    expect(i.routes).toEqual([]);
    expect(command(['approve', 'o/r'], io()).code).toBe(2);
    expect(command(['checklist', 'o/r'], io()).code).toBe(2);
    expect(command(['checklist'], io()).code).toBe(2);
    expect(command([], io()).code).toBe(2);
  });
  it('has real dependencies: gh, the rules file next to it, and the flow folder', () => {
    const dir = mkdtempSync(join(tmpdir(), 'real-'));
    process.env.FLOW_DIR = dir;
    const bin = join(dir, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'gh'), '#!/bin/sh\necho \'[{"body":"x"}]\'\n');
    chmodSync(join(bin, 'gh'), 0o755);
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path}`;
    try {
      const real = realIo();
      expect(real.dir).toBe(dir);
      expect(real.gh('x')).toEqual([{ body: 'x' }]);
      expect(parseSteps(real.rules())).toHaveLength(13);
    } finally {
      process.env.PATH = path;
      delete process.env.FLOW_DIR;
    }
  });
});
