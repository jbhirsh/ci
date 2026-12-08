// find.ts run as its command line, with a stand-in `gh` first on the PATH: the real `gh api` and
// `gh run download` calls (their arguments, their stdio) and the step outputs the job reads.
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runAsScript, stepOutputs } from '../lib/test-script.ts';

const REPO = 'jbhirsh/app';
const FILE = path.join(import.meta.dirname, 'find.ts');

function setup(artifacts: unknown[], mockupIssue: number | null) {
  const root = mkdtempSync(path.join(tmpdir(), 'find-app-'));
  mkdirSync(path.join(root, '.github'));
  writeFileSync(
    path.join(root, '.github/ci.json'),
    JSON.stringify({ 'visual-review': { workflow: 'visual.yml', job: 'v', folders: ['f'] } }),
  );
  const bin = path.join(root, 'bin');
  mkdirSync(bin);
  const log = path.join(root, 'gh.log');
  const manifest = JSON.stringify({
    version: 1,
    sha: 'a'.repeat(40),
    base: 'a'.repeat(40),
    event: 'workflow_dispatch',
    mockupIssue,
  });
  const script = `#!/bin/bash
echo "$@" >> '${log}'
if [ "$1" = api ]; then
  echo '${JSON.stringify({ artifacts })}'
  exit 0
fi
if [ "$1" = run ] && [ "$2" = download ]; then
  while [ $# -gt 0 ]; do
    if [ "$1" = --dir ]; then printf '%s' '${manifest}' > "$2/visual-shots.json"; fi
    shift
  done
  exit 0
fi
echo "unexpected: $@" >&2
exit 1
`;
  writeFileSync(path.join(bin, 'gh'), script);
  chmodSync(path.join(bin, 'gh'), 0o755);
  const event = path.join(root, 'event.json');
  const outputs = stepOutputs();
  const env = (branch: string, extra: Record<string, string> = {}) => {
    writeFileSync(
      event,
      JSON.stringify({
        workflow_run: {
          id: 11,
          event: 'workflow_dispatch',
          head_sha: 'm'.repeat(40),
          head_branch: branch,
          path: '.github/workflows/visual.yml',
        },
      }),
    );
    return {
      PATH: `${bin}:${process.env.PATH}`,
      HOME: root,
      APP_ROOT: root,
      GITHUB_OUTPUT: outputs.file,
      GITHUB_EVENT_PATH: event,
      GITHUB_EVENT_NAME: 'workflow_run',
      GITHUB_REPOSITORY: REPO,
      ...extra,
    };
  };
  return { env, outputs, log: () => readFileSync(log, 'utf8') };
}

describe('find.ts as a command line', () => {
  it('reads the event, asks gh, and writes the matrix for the review job', async () => {
    const t = setup([{ expired: false }], 9);
    expect(await runAsScript(FILE, [], t.env('main'))).toBe(0);
    expect(t.outputs.read()).toEqual({
      targets: JSON.stringify([{ kind: 'issue', number: 9, run: 11 }]),
      any: 'true',
    });
    const calls = t.log().trim().split('\n');
    expect(calls[0]).toBe(
      `api -X GET repos/${REPO}/actions/runs/11/artifacts?name=visual-shots&per_page=100&page=1`,
    );
    expect(calls[1]).toMatch(
      new RegExp(`^run download 11 --repo ${REPO} --name visual-shots --dir /.+/mockup-`),
    );
  });

  it("takes the repository's default branch from DEFAULT_BRANCH, main when there is none", async () => {
    const t = setup([{ expired: false }], 9);
    await runAsScript(FILE, [], t.env('trunk', { DEFAULT_BRANCH: 'trunk' }));
    expect(t.outputs.read().any).toBe('true');
    const none = setup([{ expired: false }], 9);
    await runAsScript(FILE, [], none.env('trunk'));
    expect(none.outputs.read()).toEqual({ targets: '[]', any: 'false' });
  });

  it('writes an empty matrix when the run took no shots', async () => {
    const t = setup([], null);
    expect(await runAsScript(FILE, [], t.env('main'))).toBe(0);
    expect(t.outputs.read()).toEqual({ targets: '[]', any: 'false' });
    expect(t.log().trim().split('\n')).toHaveLength(1);
  });
});
