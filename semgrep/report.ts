// The weekly Semgrep scan's findings as a report for Claude autofix's
// scheduled mode (ci#290): scan.ts has Semgrep write its JSON beside its
// usual output, and this turns that into `semgrep-report.md` (each finding's
// rule, file, line and message) and the count the caller's autofix job
// waits on. Semgrep's own errors (a file it couldn't parse) are listed too:
// they're why a scan can fail with no finding, and no fix for code.
//
// The JSON is Semgrep's: only the parts typed here are read, each checked,
// since it's a tool's output read from disk.

/** The most findings the report lists; the count says how many there were. */
export const MAX_FINDINGS = 50;

export type Finding = { rule: string; path: string; line: number; message: string };

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const text = (v: unknown) => (typeof v === 'string' ? v : '');

/** Semgrep's JSON, as findings and error messages; null when it isn't Semgrep's. */
export function parseOutput(json: string | null): { findings: Finding[]; errors: string[] } | null {
  let raw: unknown;
  try {
    raw = JSON.parse(json ?? '');
  } catch {
    return null;
  }
  if (!isRecord(raw) || !Array.isArray(raw.results)) return null;
  const findings = raw.results.filter(isRecord).map((r) => {
    const start = isRecord(r.start) ? r.start : {};
    const extra = isRecord(r.extra) ? r.extra : {};
    return {
      rule: text(r.check_id),
      path: text(r.path),
      line: Number.isInteger(start.line) ? Number(start.line) : 0,
      message: text(extra.message).trim(),
    };
  });
  const errors = (Array.isArray(raw.errors) ? raw.errors : [])
    .filter(isRecord)
    .map((e) => [text(e.type), text(e.message)].filter(Boolean).join(': ').trim())
    .filter(Boolean);
  return { findings, errors };
}

/** One line, for a table cell: no newlines, and its backslashes and pipes escaped. */
const cell = (s: string) =>
  s.replace(/\s+/g, ' ').trim().replace(/\\/g, '\\\\').replace(/\|/g, '\\|');

/** The report's Markdown. */
export function renderReport(
  { findings, errors }: { findings: Finding[]; errors: string[] },
  run: { runUrl: string; sha: string },
): string {
  const lines = [
    '# Semgrep findings on the default branch',
    '',
    `The weekly scan of \`${run.sha.slice(0, 10)}\` found ${findings.length} finding${findings.length === 1 ? '' : 's'}: [the run](${run.runUrl}).`,
    '',
  ];
  if (findings.length > 0) {
    lines.push('| Rule | File | Line | Message |', '| --- | --- | --- | --- |');
    for (const f of findings.slice(0, MAX_FINDINGS)) {
      lines.push(`| \`${cell(f.rule)}\` | \`${cell(f.path)}\` | ${f.line} | ${cell(f.message)} |`);
    }
    if (findings.length > MAX_FINDINGS) {
      lines.push('', `(${findings.length - MAX_FINDINGS} more not listed)`);
    }
    lines.push('');
  }
  if (errors.length > 0) {
    lines.push("## Semgrep's errors", '', '```text', ...errors.slice(0, 20), '```', '');
  }
  return `${lines.join('\n')}\n`;
}
