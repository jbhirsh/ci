// GitHub Actions outputs, the job summary and piped input. Outside Actions,
// output goes to stdout.

import { appendFileSync } from 'node:fs';
import type { Readable } from 'node:stream';

/**
 * Sets a step output, multi-line safe.
 */
export function setOutput(name: string, value: string) {
  const file = process.env.GITHUB_OUTPUT;
  const delimiter = `EOF_${Math.random().toString(36).slice(2)}`;
  const line = `${name}<<${delimiter}\n${value}\n${delimiter}\n`;
  if (file) appendFileSync(file, line);
  else process.stdout.write(`${name}=${value}\n`);
}

/**
 * Appends Markdown to the job summary.
 */
export function summary(markdown: string) {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (file) appendFileSync(file, `${markdown}\n`);
  else process.stdout.write(`${markdown}\n`);
}

/**
 * Reads a whole stream (stdin). Never readFileSync(0): on a runner, a non-blocking pipe throws EAGAIN.
 */
export async function readAll(stream: Readable = process.stdin): Promise<string> {
  let input = '';
  for await (const chunk of stream as AsyncIterable<Buffer | string>) input += chunk.toString();
  return input;
}
