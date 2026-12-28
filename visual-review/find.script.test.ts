// find.ts run from the command line, with a stand-in `gh`. It covers the `gh api` and
// `gh run download` calls and the step outputs.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { program } from '../lib/test-programs.ts';
import { runAsScript, stepOutputs } from '../lib/test-script.ts';
import './find.ts';

vi.mock('node:child_process', async () => (await import('../lib/test-programs.ts')).childProcess);

const REPO = 'jbhirsh/app';
const FILE = path.join(import.meta.dirname, 'find.ts');

function setup(artifacts: unknown[], mockupIssue: number | null) {
  const root = mkdtempSync(path.join(tmpdir(), 'find-app-'));
  mkdirSync(path.join(root, '.github'));
  writeFileSync(
    path.join(root, '.github/ci.json'),
    JSON.stringify({ 'visual-review': { workflow: 'visual.yml', job: 'v', folders: ['f'] } }),
  );
  const asked: string[] = [];
  const manifest = JSON.stringify({
    version: 1,
    sha: 'a'.repeat(40),
    base: 'a'.repeat(40),
    event: 'workflow_dispatch',
    mockupIssue,
  });
  program('gh', (args) => {
    asked.push(args.join(' '));
    if (args[0] === 'api') return JSON.stringify({ artifacts });
    if (args.slice(0, 2).join(' ') !== 'run download') return { status: 1, stderr: `unexpected: ${args.join(' ')}\n` };
    writeFileSync(path.join(args[args.indexOf('--dir') + 1], 'visual-shots.json'), manifest);
    return '';
  });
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
      HOME: root,
      APP_ROOT: root,
      GITHUB_OUTPUT: outputs.file,
      GITHUB_EVENT_PATH: event,
      GITHUB_EVENT_NAME: 'workflow_run',
      GITHUB_REPOSITORY: REPO,
      ...extra,
    };
  };
  return { env, outputs, asked };
}

describe('find.ts as a command line', () => {
  it('reads the event, asks gh, and writes the matrix for the review job', async () => {
    const t = setup([{ expired: false }], 9);
    expect(await runAsScript(FILE, [], t.env('main'))).toBe(0);
    expect(t.outputs.read()).toEqual({
      targets: JSON.stringify([{ kind: 'issue', number: 9, run: 11 }]),
      any: 'true',
    });
    expect(t.asked[0]).toBe(`api -X GET repos/${REPO}/actions/runs/11/artifacts?name=visual-shots&per_page=100&page=1`);
    expect(t.asked[1]).toMatch(new RegExp(`^run download 11 --repo ${REPO} --name visual-shots --dir /.+/mockup-`));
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
    expect(t.asked).toHaveLength(1);
  });
});
