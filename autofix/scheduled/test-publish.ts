// What the unit and integration tests of publish share.

import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const API = 'https://api.github.com';

export const PATCH =
  'diff --git a/api/_instagram.ts b/api/_instagram.ts\n--- a/api/_instagram.ts\n+++ b/api/_instagram.ts\n@@ -1 +1 @@\n-a\n+b\n';

export const env = (over: Record<string, string> = {}) => ({
  REPO: 'jbhirsh/app',
  LABEL: 'instagram-canary',
  GH_TOKEN: 'ghs',
  NAME: 'instagram',
  RUN_URL: 'https://run',
  RUN_ID: '77',
  BOT_TOKEN: 'pat',
  ...over,
});
export const dir = (files: Record<string, string>) => {
  const d = mkdtempSync(path.join(tmpdir(), 'pub-'));
  for (const [n, t] of Object.entries(files)) writeFileSync(path.join(d, n), t);
  return d;
};
export const LABELS = `${API}/repos/jbhirsh/app/issues?state=open&per_page=1&labels=instagram-canary`;
