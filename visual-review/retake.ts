// Takes main's screenshots again when a failed run leaves its tip without any. The tip's own run
// took none, as its merge changed no screen and that run was still going (visual-shots/reuse.ts).
// The new run is by hand, so its own failure starts nothing.

import { statusOf } from '../lib/comment.ts';
import { newest } from '../lib/github.ts';
import { sameAs } from '../visual-shots/same-as.ts';
import type { Api } from '../lib/comment.ts';

type Run = { id: number; event: string; head_sha: string; head_branch?: string | null; path?: string };

/**
 * Starts the screenshot workflow on main when `run` failed or ran out of time, and main's tip shares its pictures. A
 * cancelled run starts nothing: someone stopped it. Never throws.
 */
export function retake({
  run,
  repo,
  main,
  workflow,
  api,
  log,
}: {
  /** the finished run */
  run: (Run & { conclusion?: string | null }) | undefined;
  repo: string;
  main: string;
  workflow: string;
  api: Api;
  log: (line: string) => void;
}): void {
  if (
    !run ||
    !['failure', 'timed_out'].includes(String(run.conclusion)) ||
    run.event !== 'push' ||
    run.head_branch !== main
  )
    return;
  if (!run.path?.endsWith(`/${workflow}`)) return;
  const runs = `repos/${repo}/actions/workflows/${workflow}`;
  try {
    const { artifacts } = api('GET', `repos/${repo}/actions/runs/${run.id}/artifacts?name=visual-shots`) as {
      artifacts: unknown[];
    };
    // A later job failed it: its shots are there.
    if (artifacts.length > 0) return;
    let at: string | null = (api('GET', `repos/${repo}/commits/${encodeURIComponent(main)}`) as { sha: string }).sha;
    if (at === run.head_sha) return;
    while (at && at !== run.head_sha) {
      const found = api('GET', `${runs}/runs?event=push&head_sha=${at}&per_page=10`) as { workflow_runs: Run[] };
      const tip = newest(found.workflow_runs);
      at = tip ? sameAs(api, repo, tip.id) : null;
    }
    if (!at) return;
    api('POST', `${runs}/dispatches`, { ref: main });
    log(`run ${run.id} failed, and ${main}'s tip shares its screenshots: taking them again`);
  } catch (error) {
    const why = statusOf(error) === 403 ? 'the job needs `actions: write`' : (error as Error).message;
    log(`::notice::visual-review/retake: ${main}'s screenshots weren't taken again: ${why}`);
  }
}
