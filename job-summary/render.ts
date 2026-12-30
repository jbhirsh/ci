import type { Model, ModelTest } from './model.ts';
import { must } from '../lib/must.ts';

// The job summary's Markdown (summary.ts): verdict, attention items and a link
// to the full report. GitHub's run page can't show more than Markdown well.
// Also the PR comment section (comment.ts). Outside text is escaped.

/** Each list in Needs attention names at most this many. */
export const ATTENTION = 5;
/** The most a summary may hold: GitHub drops one over 1 MiB. */
export const MAX_BYTES = 900_000;

/** Inline text, one line, escaped, so "renders <Card />" keeps its tag. */
export function cell(text: string) {
  return text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/([\\`*_[\]|])/g, '\\$1');
}

/**
 * A time as people read it: 40ms, 3.2s, 12s, 3m 05s, 1h 02m.
 */
export function duration(seconds: number) {
  if (seconds === 0) return '0s';
  if (seconds < 1) return `${Math.max(1, Math.round(seconds * 1000))}ms`;
  if (seconds < 10) return `${Math.round(seconds * 10) / 10}s`;
  const s = Math.round(seconds);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`;
}

/** A ms time as the card writes it, to a tenth under 10 ms, so 0.2ms isn't "1ms". */
export function milliseconds(ms: number) {
  if (ms === 0) return '0ms';
  if (ms < 1) return `${ms.toFixed(1)}ms`;
  if (ms < 10) return `${Math.round(ms * 10) / 10}ms`;
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return duration(ms / 1000);
}

/** How much over usual: "+18%", or "+40s" over zero (API times are whole seconds). */
export function over(seconds: number, typical: number, format = duration) {
  if (typical <= 0) return `+${format(seconds - typical)}`;
  return `+${Math.round((seconds / typical - 1) * 100)}%`;
}

/**
 * A noun, plural unless one.
 */
function count(n: number, noun: string) {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

/**
 * A test's name in a sentence: its title, and where it is.
 */
function testName(t: ModelTest) {
  const where = [t.folder + t.file, t.block].filter(Boolean).join(' › ');
  return where ? `${cell(t.title)} (${cell(where)})` : cell(t.title);
}

/**
 * Lists capped at ATTENTION, saying how many more the report has.
 */
function capped(items: string[]) {
  return items.length > ATTENTION
    ? [...items.slice(0, ATTENTION), `…and ${items.length - ATTENTION} more in the report`]
    : items;
}

type Counted = {
  tests: NonNullable<Model['tests']>;
  ran: NonNullable<Model['tests']>;
  failed: NonNullable<Model['tests']>;
  failedSteps: Model['steps'];
  passed: string;
  unfinished: boolean;
};

/** The verdict's first parts: what failed, or what passed. */
function outcome(model: Model, { tests, ran, failed, failedSteps, passed, unfinished }: Counted): string[] {
  if (failed.length) return [`❌ ${failed.length} of ${count(ran.length, model.noun)} failed`];
  if (failedSteps.length) {
    // A step can fail after every test passed (a coverage threshold).
    const step = `❌ ${cell(must(failedSteps[0]).name)} failed`;
    return model.tests ? [step, passed] : [step];
  }
  if (model.tests && !ran.length && tests.length) return [`⚪ all ${count(tests.length, model.noun)} skipped`];
  if (model.tests) return [`✅ ${passed}`];
  return [unfinished ? '✅ no step failed so far' : '✅ no step failed'];
}

/**
 * The verdict: what failed, or that everything passed, then the job's time
 * and how it compares with its usual time.
 */
export function verdict(model: Model) {
  const tests = model.tests ?? [];
  const ran = tests.filter((t) => t.result !== 'skipped');
  const failed = tests.filter((t) => t.result === 'failed');
  const rerun = tests.filter((t) => t.result === 'passed on re-run');
  const failedSteps = model.steps.filter((s) => s.conclusion === 'failure');
  const unfinished = model.steps.some((s) => s.conclusion === 'running');
  const passed = `${count(ran.length, model.noun)} passed${rerun.length ? `, ${rerun.length} on re-run` : ''}`;
  const parts = outcome(model, { tests, ran, failed, failedSteps, passed, unfinished });
  if (model.run) parts.push(duration(model.seconds));
  if (model.run && model.usual) {
    const pct = Math.round((model.seconds / model.usual - 1) * 100);
    parts.push(
      Math.abs(pct) < 5 ? 'about as long as usual' : `${Math.abs(pct)}% ${pct > 0 ? 'slower' : 'faster'} than usual`,
    );
  }
  return parts.join(' · ');
}

/**
 * Attention items by kind: failed tests (else steps), passed on re-run, flaky, slower (probes too). Shared with
 * comment.ts so both agree.
 */
export function attention(model: Model): string[] {
  const tests = model.tests ?? [];
  const failed = tests.filter((t) => t.result === 'failed');
  const rerun = tests.filter((t) => t.result === 'passed on re-run');
  const flaky = tests.filter((t) => t.flaky);
  const failedSteps = model.steps.filter((s) => s.conclusion === 'failure');
  const items: string[] = [];
  for (const t of failed.slice(0, ATTENTION)) {
    const first = t.message.split('\n').find((l) => l.trim()) ?? '';
    items.push(`- **Failed:** ${testName(t)} after ${duration(t.seconds)}${first ? `: ${cell(first)}` : ''}`);
  }
  if (failed.length > ATTENTION) {
    items.push(`- …and ${failed.length - ATTENTION} more failed ${model.noun}s, in the report`);
  }
  if (!failed.length) {
    for (const s of failedSteps) items.push(`- **Failed step:** ${cell(s.name)}`);
  }
  if (rerun.length) {
    items.push(`- **Passed on re-run:** ${capped(rerun.map(testName)).join(' · ')}`);
  }
  if (flaky.length) {
    items.push(
      `- **Flaky:** ${capped(
        flaky.map((t) => {
          const results = [...t.hist, t.result].filter(Boolean);
          const bad = results.filter((r) => r === 'failed' || r === 'passed on re-run').length;
          return `${testName(t)}, failed ${bad} of its last ${results.length} runs`;
        }),
      ).join(' · ')}`,
    );
  }
  const slow = [
    ...model.steps
      .filter((s) => s.slower)
      .map((s) => ({ name: cell(s.name), seconds: s.seconds, usual: s.usual, format: duration })),
    ...tests
      .filter((t) => t.slower)
      .map((t) => ({ name: testName(t), seconds: t.seconds, usual: t.usual, format: duration })),
    // A measurement's in ms, written as the report's card writes them.
    ...(model.measurements?.rows ?? [])
      .filter((m) => m.slower)
      .map((m) => ({
        name: `${cell(m.op)} › ${cell(m.label)}, ${m.start}`,
        seconds: m.ms,
        usual: m.usual,
        format: milliseconds,
      })),
  ];
  if (slow.length) {
    items.push(
      `- **Slower than usual:** ${capped(
        slow.map(({ name, seconds, usual, format }) => {
          const typical = usual ?? seconds;
          return `${name}: ${format(seconds)}, usually ${format(typical)} (${over(seconds, typical, format)})`;
        }),
      ).join(' · ')}`,
    );
  }
  return items;
}

/**
 * The summary's Markdown.
 *
 * @param model
 * @param reportLink the run's report ('' when there's none)
 */
export function render(model: Model, reportLink: string): string {
  const lines = [`### ${cell(model.job)}: ${verdict(model)}`, ''];
  if (reportLink) {
    lines.push(
      `**[Full report](${reportLink})**: every step and ${model.noun} beside its recent runs. It's published once the workflow finishes.`,
      '',
    );
  }
  if (model.problem) lines.push(`No step times or history: ${cell(model.problem)}`, '');
  const items = attention(model);
  if (items.length) lines.push('**Needs attention**', '', ...items, '');
  return fit(lines.join('\n').trimEnd());
}

/**
 * The job's PR comment section: verdict and report, then attention items, without headings.
 *
 * @param model
 * @param reportLink the run's report ('' when there's none)
 */
export function section(model: Model, reportLink: string): string {
  const head = [verdict(model), reportLink ? `[Full report](${reportLink})` : ''].filter(Boolean).join(' · ');
  const problem = model.problem ? [`- **No step times or history:** ${cell(model.problem)}`] : [];
  return [`**${cell(model.job)}:** ${head}`, ...problem, ...attention(model)].join('\n');
}

/**
 * The summary, cut to MAX_BYTES at a line, saying so.
 */
export function fit(text: string) {
  if (Buffer.byteLength(text) <= MAX_BYTES) return text;
  const note = "\n\n…cut here: the summary would be over GitHub's 1 MiB limit.";
  const cut = Buffer.from(text)
    .subarray(0, MAX_BYTES - Buffer.byteLength(note))
    .toString();
  return cut.slice(0, Math.max(0, cut.lastIndexOf('\n'))) + note;
}
