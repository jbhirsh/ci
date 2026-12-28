// A main run whose merge changed no screen, while the run before it was still going, takes no
// pictures. It keeps an empty artifact named for the commit whose pictures are its own (reuse.ts).
// Visual review compares with that commit instead, and supersede.ts keeps its run going.

import { pages } from '../lib/github.ts';
import type { Api } from '../lib/comment.ts';

/** The commit whose pictures a main run's are, by the artifact it kept, or null. */
export function sameAs(api: Api, repo: string, runId: number): string | null {
  const kept = pages(api, `repos/${repo}/actions/runs/${runId}/artifacts`, 'artifacts') as { name: string }[];
  // visual-shots/action.yml writes this name.
  const named = kept.map(({ name }) => /^visual-shots-same-as-([0-9a-f]{40})$/.exec(name)?.[1]);
  return named.find((sha) => sha !== undefined) ?? null;
}
