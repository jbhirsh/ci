// The axe scan's wiring in an app's checkout (ci#317), checked by visual review's self-test. A spec opts in with
// `axeAfterEach(test)`, which a new spec could forget, so that fails here.

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { must } from '../../lib/must.ts';

const SKIP = new Set(['node_modules', 'dist', 'visual-shots', 'test-results', 'coverage']);

/** Every file under `dir` that `keep` accepts, skipping dot folders, build output and dependencies. */
function filesUnder(dir: string, keep: (name: string) => boolean): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return SKIP.has(e.name) || e.name.startsWith('.') ? [] : filesUnder(full, keep);
    return keep(e.name) ? [full] : [];
  });
}

/** The file a relative import names (`./visual` is visual.ts or visual.tsx), or null when it's none we can read. */
function resolved(from: string, spec: string): string | null {
  const base = path.resolve(path.dirname(from), spec);
  return ['', '.ts', '.tsx', '/index.ts'].map((x) => base + x).find((f) => existsSync(f) && /\.tsx?$/.test(f)) ?? null;
}

/** Source text without its comments, so a call named in a comment is no call. */
export function code(text: string): string {
  let out = '';
  let from = 0;
  for (let open = text.indexOf('/*'); open !== -1; open = text.indexOf('/*', from)) {
    const close = text.indexOf('*/', open + 2);
    if (close === -1) break;
    out += text.slice(from, open);
    from = close + 2;
  }
  return (out + text.slice(from)).replace(/^[ \t]*\/\/.*/gm, '');
}

/**
 * The names a file defines (a function, or a const) whose body takes a screenshot. A body runs to the
 * next closing brace at the start of a line, as Prettier writes top-level code.
 */
export function shooters(text: string): string[] {
  return [...text.matchAll(/^(?:export )?(?:async )?(?:function (\w+)|const (\w+) =)/gm)].flatMap((m) => {
    const body = must(text.slice(m.index).split('\n}')[0]);
    return body.includes('toHaveScreenshot(') ? [must(m[1] ?? m[2])] : [];
  });
}

/**
 * Whether a spec takes screenshots: itself, or via a helper from a relative import (one hop, as apps
 * write them). Waiting helpers or deeper calls don't count.
 */
function shoots(file: string): boolean {
  const text = code(readFileSync(file, 'utf8'));
  if (text.includes('toHaveScreenshot(')) return true;
  const called = new Set([...text.matchAll(/\b([A-Za-z_$][\w$]*)\(/g)].map((m) => m[1]));
  return [...text.matchAll(/from ['"](\.[^'"]+)['"]/g)].some((m) => {
    const dep = resolved(file, must(m[1]));
    return dep !== null && shooters(code(readFileSync(dep, 'utf8'))).some((n) => called.has(n));
  });
}

/** The app's specs that take screenshots, relative to its root. */
export function visualSpecs(root: string): string[] {
  return filesUnder(root, (n) => /\.spec\.ts$/.test(n))
    .filter((f) => shoots(f))
    .map((f) => path.relative(root, f));
}

/** A shared helper a visual spec opts into: the file an app holds, and the call a spec makes. */
type Helper = { label: string; file: string; call: string; does: string };

/**
 * An app without the file passes, told so: its own PR wires it.
 *
 * @returns what to print; throws when a visual spec doesn't call the helper
 */
function checkWired(root: string, h: Helper): string[] {
  const specs = visualSpecs(root);
  if (!specs.length) return [`${h.label}: no visual specs; nothing to scan.`];
  const held = filesUnder(root, (n) => n === h.file);
  if (!held.length) {
    return [`${h.label}: ${specs.length} visual spec(s) and no ${h.file} yet; the app's own PR adds and wires it.`];
  }
  // a copy importing the keyboard walk fails specs without it. Older, unsynced copies don't import it,
  // and the sync adds both
  const lone = held.filter(
    (f) =>
      code(readFileSync(f, 'utf8')).includes('./keys-check') &&
      !existsSync(path.join(path.dirname(f), 'keys-check.ts')),
  );
  if (lone.length) {
    throw new Error(
      `${lone.map((f) => path.relative(root, f)).join(', ')} imports keys-check.ts, which is not beside it: jbhirsh/ci's sync puts both files in the test folder, so run the sync (or copy keys-check.ts from jbhirsh/ci's visual-review/axe/)`,
    );
  }
  const bare = specs.filter((s) => !code(readFileSync(path.join(root, s), 'utf8')).includes(`${h.call}(`));
  if (bare.length) {
    throw new Error(
      `${bare.join(', ')} take screenshots but never call ${h.call}(test): add it at the top of the spec, so every state it shoots is ${h.does}`,
    );
  }
  return [`${h.label}: ${specs.length} visual spec(s), all ${h.does} (${specs.join(', ')}).`];
}

/** The axe scan's wiring: every visual spec calls `axeAfterEach(test)`. */
export const wired = (root: string): string[] =>
  checkWired(root, {
    label: 'axe',
    file: 'axe-check.ts',
    call: 'axeAfterEach',
    does: 'scanned',
  });

/** The reduced-motion check's wiring (ci#317, step 7): every visual spec calls `motionAfterEach(test)`. */
export const motionWired = (root: string): string[] =>
  checkWired(root, {
    label: 'motion',
    file: 'motion-check.ts',
    call: 'motionAfterEach',
    does: 'checked',
  });
