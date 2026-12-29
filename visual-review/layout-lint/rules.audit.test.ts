// Every rule has a real page it flags and one it leaves alone (ci#317, step 10). A `CHECK_OF` rule
// with no proof listed here fails, naming it. Write its pages and list it below.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CHECK_OF } from './rules.ts';

const here = (f: string) => new URL(f, import.meta.url);
const PAGES = 'rules.pages.integration.test.ts';
const PROOFS = 'rules.proofs.integration.test.ts';
const NUMBERS = 'numbers.integration.test.ts';

/** Where each rule's real-page proof is. */
const PROOF_OF: Record<string, string> = {
  centred: PAGES,
  aligned: PAGES,
  'same-edges': PAGES,
  'between-neighbours': PAGES,
  'label-field': PAGES,
  'same-size': PAGES,
  'same-gaps': PAGES,
  'icon-size': PAGES,
  'text-sizes': PAGES,
  'tap-area': PAGES,
  'big-control': PAGES,
  'on-screen': PAGES,
  padded: PAGES,
  'text-clipped': PAGES,
  'hidden-part': PAGES,
  buried: PAGES,
  contrast: PAGES,
  overlapping: PAGES,
  alike: PROOFS,
  'placed-alike': PROOFS,
  stress: PROOFS,
  'mock-edit': PROOFS,
  copy: 'copy.integration.test.ts',
  'long-name': 'measure.integration.test.ts',
  components: 'measure.integration.test.ts',
  'matches-mock': 'page.integration.test.ts',
  axe: 'capture.axe.integration.test.ts',
  motion: 'capture.motion.integration.test.ts',
  'edge-contrast': NUMBERS,
  'line-length': NUMBERS,
  'early-wrap': NUMBERS,
  'body-size': NUMBERS,
  'field-size': NUMBERS,
  'drop-width': NUMBERS,
  'pill-words': NUMBERS,
  'gap-scale': NUMBERS,
  gutter: NUMBERS,
  'row-align': NUMBERS,
  'wrapped-button': NUMBERS,
  'wrapped-text': NUMBERS,
  'text-column': NUMBERS,
  'icon-text': NUMBERS,
  safearea: 'safearea.integration.test.ts',
  'dead-band': 'spacing.integration.test.ts',
  'thumb-zone': 'spacing.integration.test.ts',
  'native-tick': 'native-tick.integration.test.ts',
};

describe('every rule has a real page that proves it', () => {
  it.each(Object.keys(CHECK_OF))('%s names a proof file that exists', (rule) => {
    expect(PROOF_OF[rule], `${rule} has no proof listed in rules.audit.test.ts`).toBeDefined();
    expect(() => readFileSync(here(PROOF_OF[rule]))).not.toThrow();
  });

  it.each(Object.entries(PROOF_OF))('the file for %s mentions it by name', (rule, file) => {
    const text = readFileSync(here(file), 'utf8');
    expect(text.toLowerCase()).toContain(rule);
  });
});
