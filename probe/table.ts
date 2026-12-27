// The probe's cold/warm table for the job summary, from a results file (results.ts), in
// job-summary's duration() format, then the notes. Pure. A missing side reads "none"; with no cold
// flag seen at all, Cold says "not seen this run" rather than guess. The first paint's row is apart:
// its Cold is the page's first visit (results.ts).

import { cell, duration } from '../job-summary/render.ts';
import { aggregate, PAINT } from './results.ts';
import type { Results } from './results.ts';

/** A time in ms as the summary writes it. */
export const ms = (ms: number): string => duration(ms / 1000);

/**
 * The summary's Markdown for a run's results. `repeats` is the setting
 * (how many warm loads the median is of), named in the Warm heading.
 */
export function table(
  results: Results,
  { repeats, title = 'Performance probe' }: { repeats?: number; title?: string } = {},
): string {
  const rows = aggregate(results.measurements);
  const lines = [`### ${title}`, ''];
  const where = [results.target, results.environment].filter(Boolean).map(cell).join(', ');
  if (where) lines.push(where, '');
  if (rows.length === 0) {
    lines.push('No measurements this run.');
  } else {
    const anyCold = rows.some((row) => row.phase !== PAINT && row.cold !== null);
    const warm = repeats === undefined ? 'Warm (median)' : `Warm (median of ${repeats})`;
    lines.push(
      `| Request | Phase | Cold | ${warm} |`,
      '|---|---|---:|---:|',
      ...rows.map((row) => {
        const phase = row.label ? `${cell(row.phase)} (${cell(row.label)})` : cell(row.phase);
        const unseen = !anyCold && row.phase !== PAINT;
        const cold = unseen ? 'not seen this run' : row.cold === null ? 'none' : ms(row.cold);
        const warm = row.warm === null ? 'none' : ms(row.warm);
        return `| ${cell(row.name)} | ${phase} | ${cold} | ${warm} |`;
      }),
    );
  }
  if (results.notes.length > 0) lines.push('', ...results.notes.map((note) => `- ${cell(note)}`));
  return `${lines.join('\n')}\n`;
}
