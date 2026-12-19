// The axe scan's wiring in an app's checkout (ci#317), checked by visual review's self-test. The scan is one shared file, `axe-check.ts`, copied into the app's test folder, and a visual spec
// opts every test in it in with `axeAfterEach(test)`. That one call per file would be an opt-in a new
// spec could forget, so this fails when the app holds the file and a visual spec (a spec that takes
// screenshots, directly or through a helper it imports) doesn't call it. An app that doesn't hold
// the file yet is told so and passes: the app's own PR adds it and wires it.

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const SKIP = new Set(['node_modules', 'dist', 'visual-shots', 'test-results', 'coverage']);

/** Every file under `dir` that `keep` accepts, skipping dot folders, build output and dependencies. */
function filesUnder(dir: string, keep: (name: string) => boolean): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory())
      return SKIP.has(e.name) || e.name.startsWith('.') ? [] : filesUnder(full, keep);
    return keep(e.name) ? [full] : [];
  });
}

/** The file a relative import names (`./visual` is visual.ts or visual.tsx), or null when it's none we can read. */
function resolved(from: string, spec: string): string | null {
  const base = path.resolve(path.dirname(from), spec);
  return (
    ['', '.ts', '.tsx', '/index.ts']
      .map((x) => base + x)
      .find((f) => existsSync(f) && /\.tsx?$/.test(f)) ?? null
  );
}

/** Source text without its comments, so a call named in a comment is no call. */
export function code(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*/gm, '');
}

/**
 * The names a file defines (a function, or a const) whose body takes a screenshot. A body runs to the
 * next closing brace at the start of a line, as Prettier writes top-level code.
 */
export function shooters(text: string): string[] {
  return [...text.matchAll(/^(?:export )?(?:async )?(?:function (\w+)|const (\w+) =)/gm)].flatMap(
    (m) => {
      const body = text.slice(m.index).split('\n}')[0];
      return body.includes('toHaveScreenshot(') ? [m[1] ?? m[2]] : [];
    },
  );
}

/**
 * Whether a spec takes screenshots: itself, or by calling a helper a relative import defines that does
 * (one hop, which is how the apps' visual specs are written). A spec that only calls a helper that
 * waits, or a helper that calls the shooter, is no visual spec.
 */
function shoots(file: string): boolean {
  const text = code(readFileSync(file, 'utf8'));
  if (text.includes('toHaveScreenshot(')) return true;
  const called = new Set([...text.matchAll(/\b([A-Za-z_$][\w$]*)\(/g)].map((m) => m[1]));
  return [...text.matchAll(/from ['"](\.[^'"]+)['"]/g)].some((m) => {
    const dep = resolved(file, m[1]);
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
 * @returns what to print; throws when a visual spec doesn't call the helper
 */
function checkWired(root: string, h: Helper): string[] {
  const specs = visualSpecs(root);
  if (!specs.length) return [`${h.label}: no visual specs; nothing to scan.`];
  const held = filesUnder(root, (n) => n === h.file);
  if (!held.length) {
    return [
      `${h.label}: ${specs.length} visual spec(s) and no ${h.file} yet; the app's own PR adds and wires it.`,
    ];
  }
  // a copy that imports the keyboard walk from beside it fails every spec without it; one from before the
  // walk (an app the sync has not reached yet) does not import it, and the sync adds both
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
  const bare = specs.filter(
    (s) => !code(readFileSync(path.join(root, s), 'utf8')).includes(`${h.call}(`),
  );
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
