// The shapes of a job's runs and what each run's record keeps (history.ts reads them).

import type { Start } from '../probe/results.ts';
import type { TestCase } from './junit.ts';

/** A job's step, as the Actions API gives it. */
export type Step = {
  name: string;
  conclusion: string | null;
  started_at: string | null;
  completed_at: string | null;
};

/** A job, as the Actions API gives it. */
export type Job = {
  name: string;
  conclusion: string | null;
  started_at: string | null;
  completed_at: string | null;
  html_url?: string;
  steps?: Step[];
};

/** A workflow run, as the Actions API gives it. */
export type Run = {
  id: number;
  run_number: number;
  html_url: string;
  head_branch: string | null;
  head_sha: string;
  created_at: string;
  workflow_id?: number;
  /** where its commit came from: a fork's, for a fork's pull request */
  head_repository?: { full_name: string } | null;
};

/** A test as a run's record keeps it. */
export type RecordTest = Pick<TestCase, 'name' | 'seconds' | 'result'>;

/** One earlier run of the job. */
export type PastRun = {
  run: Run;
  job: Job;
  /** null when its record couldn't be read (older than the tool, expired, or not uploaded) */
  tests: RecordTest[] | null;
  /** whether the run left a record, and so a report */
  recorded: boolean;
  /**
   * the job's time when its summary was written, from its record: the same span as this run's (null
   * without one)
   */
  seconds: number | null;
  /** its measurements, from its record, only when it kept some */
  measurements?: Recorded;
};

/** What a run's record holds: measurements only when it kept some. */
export type RunRecord = {
  tests: PastRun['tests'];
  seconds: number | null;
  measurements?: Recorded;
};

/** One value a run's record keeps. */
export type Value = { name: string; phase: string; start: Start; ms: number };

/** What a run's record keeps of its measurements. */
export type Recorded = {
  /** the deployment's environment ("production", "preview") */
  environment: string;
  values: Value[];
};
