import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { badReferences, parseSteps, STEP_NAMES } from './steps.ts';

const rules = ['FEATURES.md', 'CLAUDE.md']
  .map((f) => readFileSync(new URL(`./${f}`, import.meta.url), 'utf8'))
  .join('\n');

describe('the rules file names the 13 steps', () => {
  it('has each step once, in order, with the fixed name', () => {
    expect(parseSteps(rules).map((s) => s.name)).toEqual([...STEP_NAMES]);
    expect(parseSteps(rules).map((s) => s.n)).toEqual(STEP_NAMES.map((_, i) => i + 1));
  });

  it('has no "step N" in the prose for a step that does not exist', () => {
    expect(badReferences(rules, STEP_NAMES.length)).toEqual([]);
  });

  it('keeps the cross-references that name a step on the right one', () => {
    const at = (n: number) => rules.indexOf(`**Step ${n} · `);
    expect(rules).toMatch(/Plan comment exists \(step 7\)/);
    expect(at(7)).toBeGreaterThan(at(6));
    expect(rules).toMatch(/Plan comment \(step 7\), so a later/);
    expect(rules).toMatch(/update the Plan comment as step\s+7 says/);
  });
});

describe('the hooks name steps that exist', () => {
  it('quotes each "Step N · Name" in the hooks and shape checks as the rules write it', () => {
    const real = parseSteps(rules).map((x) => `Step ${x.n} · ${x.name}`);
    for (const file of ['flow-hook.ts', 'shape.ts']) {
      const quoted = readFileSync(new URL(`./${file}`, import.meta.url), 'utf8').match(
        /Step \d+ · [A-Z][A-Za-z ]*[A-Za-z]/g,
      );
      expect(quoted?.length).toBeGreaterThan(0);
      for (const q of quoted ?? []) expect(real).toContain(q);
    }
  });
});

describe('parseSteps', () => {
  it('trims the name and sorts by number', () => {
    expect(parseSteps('**Step 2 · Draft plan .** **Step 1 · Ticket ,**')).toEqual([
      { n: 1, name: 'Ticket' },
      { n: 2, name: 'Draft plan' },
    ]);
  });
});

describe('badReferences', () => {
  it('accepts the first and the last step', () => {
    expect(badReferences('step 1 then step 13', 13)).toEqual([]);
  });
  it('flags a step past the last and one below the first', () => {
    expect(badReferences('see step 14 and Step 0 and step 3', 13)).toEqual(['step 14', 'Step 0']);
  });
  it('ignores the bold labels', () => {
    expect(badReferences('- **Step 99 · Name.** step 2', 13)).toEqual([]);
  });
});
