import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { blocks } from '../describe/describe.ts';
import { BOT, recordLine } from './record.ts';
import { fileURLToPath } from 'node:url';
import { runAsScript } from '../lib/test-script.ts';
import { main, note, waiting } from './waiting.ts';

const REPO = 'jbhirsh/app';
const OLD = 'e'.repeat(40);
const HEAD = 'a1b2c3d4'.repeat(5);
const record = recordLine({
  sha: OLD,
  fingerprint: '01234567',
  format: 1,
  layout: '89abcdef',
  run: 5,
  assets: ['0123abcd'],
});
const withTable = `Goal.\n\n<!-- describe:${BOT} -->\n${record}\nold table\n<!-- /describe:${BOT} -->\n`;
const event = (over: Record<string, unknown> = {}) => ({
  pull_request: {
    number: 7,
    state: 'open',
    head: { sha: HEAD, repo: { full_name: REPO } },
    base: { ref: 'main' },
    ...over,
  },
});

function fake(text: string, runs: unknown[] = [], head = HEAD) {
  let body = text;
  const asked: string[] = [];
  const writes: string[] = [];
  const api = (method: string, route: string, data?: { body?: string }) => {
    asked.push(`${method} ${route}`);
    if (method === 'PATCH') {
      body = data?.body ?? '';
      writes.push(body);
      return {};
    }
    if (route.endsWith('/issues/7')) return { body };
    if (route.endsWith('/pulls/7')) return { head: { sha: head } };
    return { workflow_runs: runs };
  };
  return { api, asked, writes, now: () => body };
}
const run = (
  api: ReturnType<typeof fake>['api'],
  payload: unknown,
  log: (l: string) => void = () => {},
) =>
  waiting({
    payload: payload as Record<string, unknown>,
    repo: REPO,
    main: 'main',
    workflow: 'e2e.yml',
    api,
    log,
  });

describe('note', () => {
  it('names the commit by its first seven characters, and links the job', () => {
    expect(note(HEAD, { name: 'shots', url: 'https://x/y' })).toBe(
      `⏳ **Waiting for screenshots of \`${HEAD.slice(0, 7)}\`** from [shots](https://x/y). The table here is replaced when they finish.`,
    );
  });
});

describe('waiting skips', () => {
  it('a fork, a PR with no repository, a closed PR, and another base, without asking GitHub', () => {
    for (const over of [
      { head: { sha: HEAD, repo: null } },
      { head: { sha: HEAD, repo: { full_name: 'x/fork' } } },
      { state: 'closed' },
      { base: { ref: 'other' } },
      { base: undefined },
    ]) {
      const g = fake(withTable);
      expect(run(g.api, event(over))).toBe('skipped');
      expect(g.asked).toEqual([]);
    }
  });
  it('says so when there is no table to replace', () => {
    const logs: string[] = [];
    const g = fake('Goal.');
    expect(run(g.api, event(), (l) => logs.push(l))).toBe('skipped');
    expect(logs).toEqual(['visual-review: #7 has no table to replace']);
  });
  it('a run that has finished, and says which commit by seven characters', () => {
    const logs: string[] = [];
    const g = fake(withTable, [{ id: 3, status: 'completed' }]);
    expect(run(g.api, event(), (l) => logs.push(l))).toBe('skipped');
    expect(logs).toEqual([
      `visual-review: #7's run on ${HEAD.slice(0, 7)} has finished: its review writes the table`,
    ]);
    expect(g.writes).toEqual([]);
  });
  it('a table already for this head', () => {
    const same = withTable.replace(OLD, HEAD);
    const g = fake(same);
    expect(run(g.api, event())).toBe('skipped');
  });
});

describe('waiting writes', () => {
  it('names the running job, or the commit’s checks page when there is no run yet', () => {
    const a = fake(withTable, [{ id: 3, name: 'Screens', status: 'in_progress' }]);
    expect(run(a.api, event())).toBe('written');
    expect(a.now()).toContain(`[Screens](https://github.com/${REPO}/actions/runs/3)`);
    const b = fake(withTable, [{ id: 3, status: 'queued' }]);
    run(b.api, event());
    expect(b.now()).toContain(
      '[the screenshot run](https://github.com/jbhirsh/app/actions/runs/3)',
    );
    const c = fake(withTable, []);
    run(c.api, event());
    expect(c.now()).toContain(`[its checks](https://github.com/${REPO}/commit/${HEAD}/checks)`);
    expect(c.now()).toContain(record);
    expect(blocks.find(c.now(), BOT)).toBeTruthy();
  });
  it('asks for the head’s runs of the workflow it was given, ten at most', () => {
    const g = fake(withTable);
    run(g.api, event());
    expect(g.asked).toContain(
      `GET repos/${REPO}/actions/workflows/e2e.yml/runs?event=pull_request&head_sha=${HEAD}&per_page=10`,
    );
  });
  it('writes nothing when a newer push has taken the head meanwhile', () => {
    let reads = 0;
    const g = fake(withTable);
    const api: typeof g.api = (m, r, d) => {
      if (r.endsWith('/pulls/7')) return { head: { sha: ++reads > 1 ? 'f'.repeat(40) : HEAD } };
      return g.api(m, r, d);
    };
    run(api, event());
    expect(g.writes).toEqual([]);
  });
});

describe('main', () => {
  const root = () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'wait-'));
    mkdirSync(path.join(dir, '.github'));
    return dir;
  };
  const withRoot = (dir: string, fn: () => void) => {
    const was = process.env.APP_ROOT;
    process.env.APP_ROOT = dir;
    try {
      fn();
    } finally {
      if (was === undefined) delete process.env.APP_ROOT;
      else process.env.APP_ROOT = was;
    }
  };
  const config = (dir: string, vr?: object) =>
    writeFileSync(
      path.join(dir, '.github', 'ci.json'),
      JSON.stringify(vr ? { 'visual-review': vr } : {}),
    );
  const eventFile = (dir: string, payload: unknown) => {
    const f = path.join(dir, 'event.json');
    writeFileSync(f, JSON.stringify(payload));
    return f;
  };
  const vr = { workflow: 'shots.yml', job: 'shots', folders: ['x/*'] };
  afterEach(() => vi.restoreAllMocks());

  it('needs the visual-review key', () => {
    const dir = root();
    config(dir);
    withRoot(dir, () =>
      expect(() => main({ GITHUB_EVENT_PATH: eventFile(dir, event()) })).toThrow(
        '.github/ci.json has no visual-review key',
      ),
    );
  });
  it('reads the event, the repository and the default branch, and the workflow from the settings', () => {
    const dir = root();
    config(dir, vr);
    const g = fake(withTable, [{ id: 3, status: 'in_progress' }]);
    withRoot(dir, () => {
      const env = {
        GITHUB_EVENT_PATH: eventFile(dir, event({ base: { ref: 'trunk' } })),
        GITHUB_REPOSITORY: REPO,
        DEFAULT_BRANCH: 'trunk',
      };
      expect(main(env, g.api)).toBe('written');
      expect(g.asked.join('\n')).toContain('workflows/shots.yml/runs');
      // with no default branch given it is main
      const none = fake(withTable);
      expect(main({ ...env, DEFAULT_BRANCH: undefined }, none.api)).toBe('skipped');
      expect(none.asked).toEqual([]);
      const plain = fake(withTable);
      expect(
        main(
          { ...env, DEFAULT_BRANCH: undefined, GITHUB_EVENT_PATH: eventFile(dir, event()) },
          plain.api,
        ),
      ).toBe('written');
      // another repository's PR is a fork's here
      const fork = fake(withTable);
      expect(main({ ...env, GITHUB_REPOSITORY: 'x/y' }, fork.api)).toBe('skipped');
      expect(() => main({ GITHUB_REPOSITORY: REPO }, g.api)).toThrow();
    });
  });
});

describe('waiting.ts as a command', () => {
  it('runs main with its environment', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'wait-cmd-'));
    mkdirSync(path.join(dir, '.github'));
    writeFileSync(path.join(dir, '.github', 'ci.json'), '{}');
    const file = fileURLToPath(new URL('./waiting.ts', import.meta.url));
    await expect(runAsScript(file, [], { APP_ROOT: dir })).rejects.toThrow(
      '.github/ci.json has no visual-review key',
    );
  });
});
