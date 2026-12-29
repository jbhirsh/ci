import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { blocks } from '../describe/describe.ts';
import { BOT, recordLine } from './record.ts';
import { main, note, waiting } from './waiting.ts';

const REPO = 'jbhirsh/app';
const OLD = 'e'.repeat(40);
const HEAD = 'a'.repeat(40);
const record = recordLine({
  sha: OLD,
  fingerprint: '01234567',
  format: 1,
  layout: '89abcdef',
  run: 5,
  assets: ['0123abcd'],
});
const table = `${record}\n**Visual changes: 1 screen changed** since \`${OLD.slice(0, 7)}\``;
const body = (inner: string) => `Goal.\n\n<!-- describe:${BOT} -->\n${inner}\n<!-- /describe:${BOT} -->\n\nEnd.`;
const payload = (over: Record<string, unknown> = {}) => ({
  pull_request: {
    number: 7,
    state: 'open',
    head: { sha: HEAD, repo: { full_name: REPO } },
    base: { ref: 'main' },
    ...over,
  },
});
const RUNS = `GET repos/${REPO}/actions/workflows/e2e.yml/runs?head_sha=${HEAD}&per_page=20`;

/** A PR with `text` as its description, and the screenshot runs listed; returns what was written. */
function setup(text: string, runs: unknown[], head = HEAD) {
  const writes: string[] = [];
  let current = text;
  const api = (method: string, route: string, data?: { body?: string }) => {
    if (method === 'PATCH') {
      current = data?.body ?? '';
      writes.push(current);
      return {};
    }
    if (route === `repos/${REPO}/issues/7`) return { body: current };
    if (route === `repos/${REPO}/pulls/7`) return { head: { sha: head } };
    if (`${method} ${route}` === RUNS) return { workflow_runs: runs };
    throw new Error(`unexpected ${method} ${route}`);
  };
  return { api, writes, now: () => current };
}
const run = (over: Record<string, unknown>, api: ReturnType<typeof setup>['api'], p = payload()) =>
  waiting({
    payload: p,
    repo: REPO,
    main: 'main',
    workflow: 'e2e.yml',
    api,
    log: () => {},
    ...over,
  });

describe('waiting', () => {
  it("replaces an older commit's table with a note linking the running job, keeping the record", () => {
    const s = setup(body(table), [{ id: 41, event: 'pull_request', name: 'E2E', status: 'in_progress' }]);
    expect(run({}, s.api)).toBe('written');
    const at = blocks.find(s.now(), BOT);
    const block = at ? s.now().slice(at.from, at.to) : '';
    expect(block).toContain(record);
    expect(block).toContain(note(HEAD, { name: 'E2E', url: `https://github.com/${REPO}/actions/runs/41` }));
    expect(block).not.toContain('Visual changes');
    expect(s.now()).toContain('Goal.');
    expect(s.now()).toContain('End.');
  });

  it("links the commit's checks page while the run doesn't exist yet", () => {
    const s = setup(body(table), []);
    run({}, s.api);
    expect(s.now()).toContain(`https://github.com/${REPO}/commit/${HEAD}/checks`);
  });

  it("passes over a run on the head that isn't the PR's", () => {
    const s = setup(body(table), [{ id: 41, event: 'push', name: 'E2E', status: 'completed' }]);
    expect(run({}, s.api)).toBe('written');
    expect(s.now()).toContain(`https://github.com/${REPO}/commit/${HEAD}/checks`);
  });

  it('writes nothing twice', () => {
    const s = setup(body(table), []);
    run({}, s.api);
    expect(run({}, s.api)).toBe('skipped');
    expect(s.writes).toHaveLength(1);
  });

  it('leaves a description with no table, or one already for this head, alone', () => {
    const none = setup('Goal.\n', []);
    expect(run({}, none.api)).toBe('skipped');
    const same = setup(body(table.replaceAll(OLD, HEAD)), []);
    expect(run({}, same.api)).toBe('skipped');
    expect(none.writes.concat(same.writes)).toEqual([]);
  });

  it("leaves the table to the review when the head's run has finished", () => {
    const s = setup(body(table), [{ id: 41, event: 'pull_request', name: 'E2E', status: 'completed' }]);
    expect(run({}, s.api)).toBe('skipped');
    expect(s.writes).toEqual([]);
  });

  it("skips a fork's PR, another base, and a closed PR", () => {
    const s = setup(body(table), []);
    expect(run({}, s.api, payload({ head: { sha: HEAD, repo: { full_name: 'x/y' } } }))).toBe('skipped');
    expect(run({}, s.api, payload({ base: { ref: 'dev' } }))).toBe('skipped');
    expect(run({}, s.api, payload({ state: 'closed' }))).toBe('skipped');
    expect(s.writes).toEqual([]);
  });

  it('writes nothing when a newer push arrives before it writes', () => {
    const s = setup(body(table), []);
    let reads = 0;
    const api: typeof s.api = (method, route, data) =>
      route === `repos/${REPO}/pulls/7` && ++reads > 1 ? { head: { sha: 'b'.repeat(40) } } : s.api(method, route, data);
    run({}, api);
    expect(s.writes).toEqual([]);
  });

  it('never overwrites a table the review wrote for this head meanwhile', () => {
    const s = setup(body(table), []);
    let reads = 0;
    const api: typeof s.api = (method, route, data) => {
      // The review's write lands between this step's two reads of the description.
      if (route === `repos/${REPO}/issues/7` && method === 'GET' && ++reads === 2) {
        s.api('PATCH', route, { body: body(table.replaceAll(OLD, HEAD)) });
      }
      return s.api(method, route, data);
    };
    run({}, api);
    expect(s.now()).toContain('Visual changes');
    expect(s.now()).not.toContain('Waiting');
  });

  it('still writes over a description whose table lost its record meanwhile', () => {
    const s = setup(body(table), []);
    let reads = 0;
    const api: typeof s.api = (method, route, data) => {
      if (route === `repos/${REPO}/issues/7` && method === 'GET' && ++reads === 2) {
        s.api('PATCH', route, { body: body('edited by hand') });
      }
      return s.api(method, route, data);
    };
    expect(run({}, api)).toBe('written');
    expect(s.now()).toContain(record);
  });
});

describe('main, after a finished description run (ci#465)', () => {
  const run = (event: unknown, pulls: unknown[], name?: string) => {
    const app = mkdtempSync(path.join(tmpdir(), 'app-'));
    mkdirSync(path.join(app, '.github'));
    writeFileSync(
      path.join(app, '.github/ci.json'),
      JSON.stringify({ 'visual-review': { workflow: 'e2e.yml', job: 'e2e', folders: ['shots'] } }),
    );
    vi.stubEnv('APP_ROOT', app);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const file = path.join(app, 'event.json');
    writeFileSync(file, JSON.stringify(event));
    const routes: string[] = [];
    const got = main(
      { GITHUB_EVENT_NAME: name, GITHUB_EVENT_PATH: file, GITHUB_REPOSITORY: REPO },
      (_method, route) => {
        routes.push(route);
        if (route.endsWith('/pulls?per_page=100')) return pulls;
        if (route.endsWith('/pulls/7')) return pulls[0] ?? { head: { sha: HEAD } };
        return { body: 'no table' };
      },
    );
    return { got, routes };
  };
  const finished = { workflow_run: { head_sha: HEAD, event: 'pull_request' } };

  it('works on the PR of the run’s commit', () => {
    const { got, routes } = run(finished, [payload().pull_request]);
    expect(got).toBe('skipped');
    expect(routes).toContain(`repos/${REPO}/issues/7`);
  });

  it('works on the PR a start by number names', () => {
    const { routes } = run({ inputs: { pr: '7' } }, [payload().pull_request], 'workflow_dispatch');
    expect(routes).toContain(`repos/${REPO}/pulls/7`);
    expect(routes).toContain(`repos/${REPO}/issues/7`);
  });

  it('does nothing for a commit no open PR heads', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { got, routes } = run(finished, []);
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/\S/));
    expect(got).toBe('skipped');
    expect(routes).toHaveLength(1);
  });
});
