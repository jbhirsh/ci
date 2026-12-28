import { describe, expect, it, vi } from 'vitest';
import { committed } from '../lib/test-programs.ts';
import { main } from './gate.ts';
import { SHA, run } from './test-gate.ts';

vi.mock('node:child_process', async () => (await import('../lib/test-programs.ts')).childProcess);

describe('main', () => {
  const env = {
    GITHUB_REPOSITORY: 'jbhirsh/app',
    HEAD_SHA: SHA,
    WORKFLOW_REF: 'jbhirsh/app/.github/workflows/claude-autofix.yml@refs/heads/main',
    BASE_REF: 'main',
  };

  it("answers pending from the head's runs, less the exemptions on the default branch", () => {
    const root = committed({
      '.github/ci.json': JSON.stringify({ autofix: { exempt: { 'PR pictures': 'pictures' } } }),
    });
    const asked: string[] = [];
    const out = main(['pending'], env, {
      root,
      fetchRuns: (repo, sha) => {
        asked.push(repo, sha);
        return [
          {
            workflow_runs: [
              run({ name: 'Smoke gate', status: 'queued', conclusion: null }),
              run({
                id: 2,
                name: 'PR pictures',
                path: 'v.yml',
                status: 'queued',
                conclusion: null,
              }),
            ],
          },
        ];
      },
    });
    expect(out).toBe('Smoke gate');
    expect(asked).toEqual(['jbhirsh/app', SHA]);
  });

  it("counts a run a PR's job started by hand among the head's runs", () => {
    const root = committed({ '.github/ci.json': '{}' });
    const started = run({
      id: 4,
      name: 'Visual shots',
      path: '.github/workflows/visual-shots.yml',
      event: 'workflow_dispatch',
      display_title: 'Visual shots · PR #5',
      status: 'in_progress',
      conclusion: null,
    });
    const plain = run({ id: 5, event: 'workflow_dispatch', path: 'other.yml', status: 'queued', conclusion: null });
    const out = main(['pending'], env, { root, fetchRuns: () => ({ workflow_runs: [started, plain] }) });
    expect(out).toBe('Visual shots');
  });

  it('fails bad usage and bad input', () => {
    const io = { root: '.', fetchRuns: () => ({ workflow_runs: [] }) };
    expect(() => main([], env, io)).toThrow('usage');
    expect(() => main(['green'], env, io)).toThrow('needs workflow files');
    expect(() => main(['green', 'ci.yml'], { ...env, HEAD_SHA: 'main' }, io)).toThrow('commit SHA');
    expect(() => main(['green', 'ci.yml'], { ...env, GITHUB_REPOSITORY: 'x' }, io)).toThrow('owner/name');
    expect(() => main(['pending'], { ...env, WORKFLOW_REF: '' }, io)).toThrow('is not set');
    const bad = committed({ '.github/ci.json': '{"autofix": {"exempt": ["PR pictures"]}}' });
    expect(() => main(['pending'], env, { ...io, root: bad })).toThrow('"autofix.exempt" must map');
  });
});
