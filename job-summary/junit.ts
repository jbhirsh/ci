// JUnit XML for job-summary (summary.ts): each test's name, time, result, place
// and failure message. Read with patterns, as nothing is installed in the app.
// Comments go and CDATA is escaped, so neither passes for elements. Non-JUnit
// yields no tests.

/** One test (a flow, a spec) from a JUnit report. */
import { must } from '../lib/must.ts';

export type TestCase = {
  name: string;
  seconds: number;
  result: 'passed' | 'failed' | 'skipped' | 'passed on re-run';
  /** the report it came from */
  file: string;
  /** a failure's first line ('' otherwise) */
  message: string;
  /** a failure's whole message, up to DETAIL_LENGTH */
  detail: string;
  /** its classname: Vitest's and Playwright's file */
  suite: string;
  /** its file attribute: Maestro's flow */
  source: string;
};

const ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
} as Record<string, string>;

/** How much of a failure's first line to keep. */
export const MESSAGE_LENGTH = 300;
/** How much of a failure's whole message to keep, for the report. */
export const DETAIL_LENGTH = 4000;

/**
 * Text with XML's entities replaced.
 */
export function unescapeXml(text: string) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole: string, code: string) => {
    if (code[0] !== '#') return ENTITIES[code.toLowerCase()] ?? whole;
    const n = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : Number(code.slice(1));
    // The pattern holds only digits, so n is a whole number from 0 up.
    return n <= 0x10ffff ? String.fromCodePoint(n) : whole;
  });
}

/**
 * Text escaped as XML would carry it.
 */
export function escapeXml(text: string) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * A tag's attributes.
 *
 * @param tag the text after the element's name, up to its `>`
 */
function attributes(tag: string): Record<string, string> {
  const found: Record<string, string> = {};
  for (const m of tag.matchAll(/(?<![\w:.-])([\w:.-]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) {
    found[must(m[1])] = unescapeXml(m[3] ?? m[4] ?? '');
  }
  return found;
}

/**
 * The first line of a failure's message, trimmed to MESSAGE_LENGTH.
 */
function firstLine(text: string) {
  const line =
    text
      .split('\n')
      .map((l) => l.trim())
      .find(Boolean) ?? '';
  return line.length > MESSAGE_LENGTH ? `${line.slice(0, MESSAGE_LENGTH - 1)}…` : line;
}

/** A test's suite (file) and name, so files' same names stay apart; one alone if the other is missing (Maestro). */
function testName(attrs: Record<string, string>) {
  const suite = (attrs.classname ?? '').trim();
  const title = (attrs.name ?? '').trim();
  if (suite && title && suite !== title) return `${suite} › ${title}`;
  return title || suite || attrs.file?.trim() || '?';
}

/** Maestro's statuses for a flow that didn't fail: anything else did. */
const OK_STATUS = /^(|success|passed|pass|ok|warning)$/;

const ATTRS = /((?:[^>"']|"[^"]*"|'[^']*')*?)/.source;

/**
 * A failure's first line and whole message, from its element's `message`
 * attribute and its text.
 *
 * @param attr the attribute, unescaped
 * @param body the text, unescaped
 */
function describeFailure(attr: string, body: string): { message: string; detail: string } {
  const message = firstLine(attr || body);
  // The text usually repeats the attribute, so it stands alone; node_modules frames are dropped.
  const joined = !attr || body.includes(attr) ? body || attr : `${attr}\n${body}`;
  const whole = joined
    .split('\n')
    .filter((l) => !/^\s*(❯|at)\s.*node_modules\//.test(l))
    .join('\n')
    .trim();
  const detail = whole.length > DETAIL_LENGTH ? `${whole.slice(0, DETAIL_LENGTH - 1)}…` : whole;
  return { message, detail };
}

// Retries show only with Playwright's `includeRetries` (PLAYWRIGHT_JUNIT_INCLUDE_RETRIES=1): Surefire's
// `<flakyFailure>` means passed on re-run; `<rerunFailure>` means it kept failing. Otherwise a retried pass
// looks plain.

/**
 * A report's tests. `<failure>`, `<error>` or a non-success status (Maestro) fails; `<skipped>` skips;
 * `<flakyFailure>` passed on re-run.
 */
export function parseJunit(xml: string, file = ''): TestCase[] {
  const text = xml
    .replace(/<!--[\s\S]*?(-->|$)/g, '')
    .replace(/<!\[CDATA\[([\s\S]*?)(\]\]>|$)/g, (_: string, inner: string) => escapeXml(inner));
  const cases: TestCase[] = [];
  const testcase = new RegExp(`<testcase\\b${ATTRS}(\\/>|>([\\s\\S]*?)<\\/testcase\\s*>)`, 'g');
  const failure = new RegExp(`<(failure|error)\\b${ATTRS}(\\/>|>([\\s\\S]*?)<\\/\\1\\s*>)`);
  const flaky = new RegExp(`<(flakyFailure|flakyError)\\b${ATTRS}(\\/>|>([\\s\\S]*?)<\\/\\1\\s*>)`);
  for (const m of text.matchAll(testcase)) {
    const attrs = attributes(must(m[1]));
    const inner = m[3] ?? '';
    const status = (attrs.status ?? '').toLowerCase();
    const failed = inner.match(failure);
    let result: TestCase['result'] = 'passed';
    let message = '';
    let detail = '';
    if (/<skipped\b/.test(inner) || /^(skip|skipped)$/.test(status)) result = 'skipped';
    if (failed || !(OK_STATUS.test(status) || result === 'skipped')) {
      result = 'failed';
      if (failed) {
        ({ message, detail } = describeFailure(
          (attributes(must(failed[2])).message ?? '').trim(),
          unescapeXml(failed[4] ?? ''),
        ));
      }
    }
    const retried = result === 'passed' ? inner.match(flaky) : null;
    if (retried) {
      result = 'passed on re-run';
      // Read only Playwright's <stackTrace>, not captured output, which isn't the failure.
      const trace = (retried[4] ?? '').match(/<stackTrace\b[^>]*>([\s\S]*?)<\/stackTrace\s*>/);
      ({ message, detail } = describeFailure(
        (attributes(must(retried[2])).message ?? '').trim(),
        unescapeXml(trace?.[1] ?? ''),
      ));
    }
    const seconds = Number(attrs.time);
    cases.push({
      name: testName(attrs),
      seconds: Number.isFinite(seconds) && seconds >= 0 ? seconds : 0,
      result,
      file,
      message,
      detail,
      suite: (attrs.classname ?? '').trim(),
      source: (attrs.file ?? '').trim(),
    });
  }
  return cases;
}

/**
 * Settles re-runs: a failure passing elsewhere reads "passed on re-run". Order is unknown (sift's retry sorts
 * first). So reports must be one suite and re-runs, or a shared name hides a failure.
 */
export function settleReruns(cases: TestCase[]): TestCase[] {
  return cases.map((c) =>
    c.result === 'failed' && cases.some((o) => o.file !== c.file && o.name === c.name && o.result === 'passed')
      ? { ...c, result: 'passed on re-run' }
      : c,
  );
}
