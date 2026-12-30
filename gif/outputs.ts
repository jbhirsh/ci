// The step outputs gif/workflow.ts's steps write.

import { appendFileSync } from 'node:fs';

/**
 * Writes step outputs, each value on one line.
 */
export function setOutputs(env: Record<string, string | undefined>, values: Record<string, string | number | boolean>) {
  if (!env.GITHUB_OUTPUT) return;
  const lines = Object.entries(values).map(([key, value]) => {
    const text = String(value);
    // Every value is a name, number or SHA list, never a line break.
    if (/[\r\n]/.test(text)) throw new Error(`pr-gif: output ${key} holds a line break`);
    return `${key}=${text}\n`;
  });
  appendFileSync(env.GITHUB_OUTPUT, lines.join(''));
}
