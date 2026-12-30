// The parts of a parsed workflow or action file that the sync tests read.

import type { Json } from './test-json.ts';

export type Step = {
  id?: string;
  if?: string;
  name?: string;
  uses: string;
  run?: string;
  with: Record<string, string>;
  env: Record<string, string>;
};
type Job = Json & {
  name: string;
  if: string;
  uses: string;
  needs: string;
  permissions: Json;
  steps: Step[];
  strategy: Json & { matrix: Json & { app: string; group: string[] } };
  concurrency: Json & { group: string };
};
export type Workflow = Json & {
  name: string;
  on: Json & {
    push: Json & { paths: string[] };
    pull_request: Json & { types: string[] };
    workflow_dispatch: Json & { inputs: Json & { app: Json & { options: string[] } } };
  };
  jobs: Record<string, Job>;
  concurrency: Json & { group: string };
  runs: { steps: Step[] };
  inputs: Json;
};
