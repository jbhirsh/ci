import { must } from '../lib/must.ts';
// Fills each `{{name}}` in a prompt template (Markdown beside each action.yml). Values are never
// rescanned, so app or PR text can't inject a placeholder. A missing value or stray `{{` throws: a
// prompt goes out whole or not at all.

const PLACEHOLDER = /\{\{(\w+)\}\}/g;

export function fill(template: string, values: Record<string, string>): string {
  const missing = new Set();
  const out = template.replace(PLACEHOLDER, (_, name: string) => {
    if (!Object.hasOwn(values, name)) {
      missing.add(name);
      return '';
    }
    return must(values[name]);
  });
  if (missing.size > 0) throw new Error(`No value for ${[...missing].join(', ')}`);
  const rest = template.replace(PLACEHOLDER, '');
  const stray = rest.indexOf('{{');
  if (stray !== -1) throw new Error(`A stray "{{" in the template near: ${rest.slice(stray, stray + 40)}`);
  return out;
}

/**
 * The names a template asks for, in order of first use.
 */
export function placeholders(template: string): string[] {
  return [...new Set([...template.matchAll(PLACEHOLDER)].map((m) => must(m[1])))];
}

/**
 * A Markdown bullet list, one item per line.
 */
export function bullets(items: string[], indent = ''): string {
  return items.map((item) => `${indent}- ${item}`).join('\n');
}
