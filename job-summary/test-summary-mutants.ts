// What the unit and integration tests of summary-mutants share.

import type { Io } from './summary.ts';
import type { Git } from './source.ts';

export const T0 = Date.parse('2026-10-29T10:00:00Z');

export const at = (s: number) => new Date(T0 + s * 1000).toISOString();

export const env = {
  JOB: 'Accessibility audit',
  GITHUB_REPOSITORY: 'jbhirsh/sift',
  GITHUB_RUN_ID: '42',
  GITHUB_RUN_ATTEMPT: '2',
};

export const thisRun = {
  id: 42,
  run_number: 42,
  html_url: 'https://gh/run/42',
  head_branch: 'feat',
  head_sha: 'abcdef123',
  created_at: at(0),
  workflow_id: 7,
};

export const job = {
  name: 'Accessibility audit',
  conclusion: null,
  started_at: at(0),
  completed_at: null,
  steps: [{ name: 'Audit', conclusion: 'success', started_at: at(0), completed_at: at(262) }],
};

export function answers(more: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    'repos/jbhirsh/sift/actions/runs/42/attempts/2/jobs?per_page=100': { jobs: [job] },
    'repos/jbhirsh/sift/actions/runs/42': thisRun,
    'repos/jbhirsh/sift': { default_branch: 'main' },
    ...more,
  };
}

export const noGit: Git = () => '';

export const options: Io = {
  git: noGit,
  page: '<script>const data = /* __REPORT_DATA__ */ null;</script>',
  read: () => {
    throw new Error('ENOENT');
  },
  glob: () => [],
  now: T0 + 300_000,
};
