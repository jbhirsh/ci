import { describe, expect, it } from 'vitest';
import { bodyProblems } from '../../pr-template/body.ts';
import { plan } from './publish.ts';
import { shaped, withExample } from './shape.ts';

const NO_ISSUE = "- No issue: this is the weekly audit's own fix.";

describe('shaped, for a PR that follows its tracking issue', () => {
  const body = `## Goal\n\n- Clear the audit.\n${NO_ISSUE}\n\n## Changes\n\nx`;
  it('says it closes the issue when the fix clears it, in place of "No issue"', () => {
    expect(shaped(body, { number: 332, closes: true })).toBe(
      '## Goal\n\n- Clear the audit.\n- Closes #332.\n\n## Changes\n\nx',
    );
  });
  it('says it is part of the issue when findings are left', () => {
    expect(shaped(body, { number: 476, closes: false })).toContain('- Part of #476.');
  });
  it('names the issue even when the goal had no "No issue" line, and passes the check', () => {
    const plain = '## Goal\n\n- Clear the audit.\n\n## Changes\n\nx';
    const out = shaped(plain, { number: 7, closes: true });
    expect(out).toContain('- Closes #7.');
    expect(out).not.toContain('No issue');
    expect(shaped('## Changes\n\nx', { number: 7, closes: true })).toBe('## Changes\n\nx');
  });
});

describe('shaped, where the goal ends', () => {
  it('puts the issue line right after the goal text, however many blank lines follow', () => {
    const body = '## Goal\n\n- Clear it.\n\n  \n\n## Changes\n\nx';
    expect(shaped(body, { number: 5, closes: true })).toBe(
      '## Goal\n\n- Clear it.\n- Closes #5.\n\n  \n\n## Changes\n\nx',
    );
  });
});

describe('shaped', () => {
  it('takes out a Plan heading with no table, keeping its comment', () => {
    const body = '## Goal\n\n- Done. No issue.\n\n## Plan\n\n<!-- a comment -->\n\n## Changes\n\nx';
    expect(shaped(body)).toBe('## Goal\n\n- Done. No issue.\n\n\n<!-- a comment -->\n\n## Changes\n\nx');
  });

  it('keeps a Plan with anything under it, for the check to judge', () => {
    const markdown = '## Goal\n\n- Part of #4\n\n## Plan\n\n| a | b |\n|---|---|\n| 1 | 2 |';
    expect(shaped(markdown)).toBe(markdown);
  });

  it('adds nothing to a goal with no text, so the check still asks for one', () => {
    const empty = '## Goal\n\n<!-- advice, Closes #1 -->\n\n## Changes';
    expect(shaped(empty)).toBe(empty);
  });

  it('keeps a Plan with its table, and takes the heading of one that is last', () => {
    const table = '## Goal\n\n- Part of #4\n\n## Plan\n\n<table><tr></tr></table>\n\n## Changes';
    expect(shaped(table)).toBe(table);
    expect(shaped('## Goal\n\n- Part of #4\n\n## Plan\n')).toBe('## Goal\n\n- Part of #4\n\n');
  });

  it('only reads a heading that is the whole line', () => {
    const body = '## Goal\n\n- Part of #4\n\n## Planning\n\n## Plan b\n';
    expect(shaped(body)).toBe(body);
    expect(shaped('## Goal \n\n- Part of #4\n')).toBe('## Goal \n\n- Part of #4\n');
    expect(shaped('## Goal \n\n- Dead code.\n')).toContain(NO_ISSUE);
  });

  it('adds the no-issue bullet at the end of a goal that names none, before the next heading', () => {
    expect(shaped('## Goal\n\n- Dead code gone.\n\n## Changes\n\nx')).toBe(
      `## Goal\n\n- Dead code gone.\n${NO_ISSUE}\n\n## Changes\n\nx`,
    );
    expect(shaped('## Goal\n\n- Dead code gone.')).toBe(`## Goal\n\n- Dead code gone.\n${NO_ISSUE}`);
  });

  it('puts it after the last line of text, past any blank or spaced lines, and ends a section only at a heading', () => {
    expect(shaped('## Goal\n\n- Use ## in text.\n\n  \n\n## Changes')).toBe(
      `## Goal\n\n- Use ## in text.\n${NO_ISSUE}\n\n  \n\n## Changes`,
    );
  });

  it('puts it under a Problem heading too, and leaves a goal with an issue alone', () => {
    expect(shaped('## Problem\n\n- It breaks.\n')).toContain(NO_ISSUE);
    for (const said of ['Closes #4', 'Part of o/r#4', 'there is no issue']) {
      const body = `## Goal\n\n- ${said}\n\n## Changes`;
      expect(shaped(body)).toBe(body);
    }
  });

  it("doesn't count the template's advice comment as naming an issue", () => {
    const body = '## Goal\n\n<!-- Ending "Closes #4" when there is an issue. no issue -->\n\n- x\n\n## Changes';
    expect(shaped(body)).toContain(NO_ISSUE);
  });

  it('reads a comment as hiding what is inside it, and an unclosed one as hiding the rest', () => {
    const hidden = '## Goal\n\n<!-- one --> text <!-- two -->\n\n## Changes';
    expect(shaped(hidden)).toContain(NO_ISSUE);
    const unclosed = '## Goal\n\n<!-- never closed\n\n## Changes';
    expect(shaped(unclosed)).toBe(unclosed);
    const adjacent = '## Goal\n\ntext --><!-- hid --> end\n\n## Changes';
    expect(shaped(adjacent)).toContain(NO_ISSUE);
    const partly = '## Goal\n\n- x <!-- a --> y <!--\n- Closes #4';
    expect(shaped(partly)).toContain(NO_ISSUE);
  });

  it('leaves a description with neither heading alone', () => {
    expect(shaped('just text\n\n## Changes')).toBe('just text\n\n## Changes');
  });

  it('passes Description Check on the shape Claude wrote for BoardGames#566', () => {
    const body = [
      '## Goal',
      '',
      '- Weekly dead-code audit reports no unused exports.',
      '',
      '## Plan',
      '',
      '<!-- A single-feature PR has no plan table. -->',
      '',
      '## Changes',
      '',
      '<!-- pr-changes:change:1 -->',
      '<!-- /pr-changes:change:1 -->',
      '',
    ].join('\n');
    const problems = bodyProblems(shaped(body));
    expect(problems.join()).not.toMatch(/issue|Plan/);
  });
});

describe('the PR the scheduled fixer opens', () => {
  it('has its description shaped', () => {
    const patch = 'diff --git a/api/x.ts b/api/x.ts\n--- a/api/x.ts\n+++ b/api/x.ts\n@@ -1 +1 @@\n-a\n+b\n';
    const [pr] = plan({
      name: 'knip',
      open: '',
      report: 'R',
      patch,
      pr: '# Fix it\n\n## Goal\n\n- Gone.\n\n## Plan\n\n<!-- c -->',
      findings: null,
      rules: { allowed: ['api/*.ts'], refused: [], refusedLines: [] },
      runUrl: 'https://run',
    });
    expect(pr?.body).toContain(NO_ISSUE);
    expect(pr?.body).not.toContain('## Plan');
  });
});

describe('withExample', () => {
  const body = '## Goal\n\n- Clear it. No issue.\n\n## Changes\n\n### 1. y\n\n[`abc1234`](https://x/commit/abc1234)';
  it('adds a line the check accepts when the run wrote no Example', () => {
    expect(bodyProblems(body).join()).toMatch(/Example/);
    expect(bodyProblems(withExample(body))).toEqual([]);
    expect(bodyProblems(withExample(body.replace('## Changes', '<!--\n**Example**\n-->\n\n## Changes')))).toEqual([]);
  });
  it('counts an Example and finds Changes only at the start of a line', () => {
    const talked = body.replace('Clear it.', 'Clear it, with no **Example** and ## Changes in passing.');
    const out = withExample(talked);
    expect(out).toContain('in passing. No issue.\n\n**Example:** none');
    expect(bodyProblems(out)).toEqual([]);
  });

  it('leaves a description that has one', () => {
    const own = body.replace('## Changes', '**Example**\n\nA case.\n\n## Changes');
    expect(withExample(own)).toBe(own);
  });
});
