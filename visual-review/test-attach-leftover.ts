// What the unit and integration tests of attach-leftover share.

import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { partMarker } from '../describe/describe.ts';
import type { Handoff } from './review-types.ts';

export const REPO = 'jbhirsh/app';

export const HEAD = 'a'.repeat(40);

export const RECORD: Handoff['record'] = {
  sha: HEAD,
  fingerprint: '1234abcd',
  format: 4,
  layout: 'abcd1234',
  run: 7,
};

export function handoff() {
  const h: Handoff = {
    version: 1,
    kind: 'pr',
    number: 5,
    head: HEAD,
    run: 7,
    record: RECORD,
    section: [partMarker('head'), 'Visual changes: 1 screen changed'].join('\n'),
    pictures: ['01.png'],
    assets: [],
    legacy: [],
  };
  const dir = mkdtempSync(path.join(tmpdir(), 'vr-attach-l-'));
  writeFileSync(path.join(dir, '01.png'), 'png');
  return { h, dir };
}
