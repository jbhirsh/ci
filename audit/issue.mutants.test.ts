import { describe, expect, it } from 'vitest';
import { issueBody } from './issue.ts';

const URL = 'https://x/run/1';
const footer = `\n\n---\n_Updated by the [weekly audit](${URL}). It closes this issue once a sweep finds nothing._\n`;
const cut = `\n\n_Cut short: the full report is in [the run](${URL})._`;

describe('issueBody, on its edges', () => {
  it('keeps a report that fits to the character, and cuts one a character over', () => {
    const findings = 'line one\nline two';
    const exact = findings.length + footer.length;
    expect(issueBody(findings, URL, exact)).toBe(findings + footer);
    expect(issueBody(findings, URL, exact + 1)).toBe(findings + footer);
    expect(issueBody(findings, URL, exact - 1)).not.toBe(findings + footer);
  });
  it('cuts a long report at the last whole line, and says where to read the rest', () => {
    const lines = Array.from({ length: 40 }, (_, i) => `finding number ${i}`);
    const max = footer.length + cut.length + 100;
    const body = issueBody(lines.join('\n'), URL, max);
    expect(body.length).toBeLessThanOrEqual(max);
    expect(body.endsWith(cut + footer)).toBe(true);
    const kept = body.slice(0, body.length - cut.length - footer.length).split('\n');
    expect(kept.every((line) => lines.includes(line))).toBe(true);
    expect(kept.length).toBeGreaterThan(1);
    expect(kept.length).toBeLessThan(40);
  });
  it('cuts a long line with no break inside it where the room ends', () => {
    const max = footer.length + cut.length + 10;
    expect(issueBody('x'.repeat(500), URL, max)).toBe(`${'x'.repeat(10)}${cut}${footer}`);
  });
});
