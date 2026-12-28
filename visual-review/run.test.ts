import { UPLOAD_FORMAT } from './review.ts';
import { BOT, recordLine } from './record.ts';
import { blocks } from '../describe/describe.ts';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { testPng } from '../lib/test-pixels.ts';
import { runAsScript, stepOutputs } from '../lib/test-script.ts';
import { gitHubIo, main, parseTarget, run, ticked as tickedBy } from './run.ts';
import type { Api } from '../lib/comment.ts';
import type { Handoff } from './review.ts';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** An app checkout whose .github/ci.json has this visual-review key, made APP_ROOT. */
function app(key: Record<string, unknown> = { workflow: 'v.yml', job: 'v', folders: ['f'] }) {
  const root = mkdtempSync(path.join(tmpdir(), 'app-'));
  mkdirSync(path.join(root, '.github'));
  writeFileSync(path.join(root, '.github/ci.json'), JSON.stringify({ 'visual-review': key }));
  vi.stubEnv('APP_ROOT', root);
  return root;
}

/** GraphQL's answer for PR 5, by its owner, as gh prints it. */
const PULL = JSON.stringify({
  data: {
    repository: {
      pullRequest: {
        author: { login: 'jbhirsh', __typename: 'User' },
        headRefName: 'claude/x',
        body: '- [ ] **You:** Screens approved',
        state: 'OPEN',
        autoMergeRequest: null,
        timelineItems: { nodes: [] },
      },
    },
  },
});

describe('parseTarget', () => {
  it('reads what find.ts writes, and nothing else', () => {
    expect(parseTarget('{"kind":"pr","number":5,"run":11}')).toEqual({
      kind: 'pr',
      number: 5,
      run: 11,
    });
    expect(parseTarget('{"kind":"issue","number":9,"run":3}')).toEqual({
      kind: 'issue',
      number: 9,
      run: 3,
    });
    for (const bad of [
      '{"kind":"pr","run":1}',
      '{"kind":"x","number":1,"run":1}',
      '{"kind":"issue","run":3}',
      '{"kind":"issue","number":9,"run":0}',
    ]) {
      expect(() => parseTarget(bad)).toThrow(/not a review target/);
    }
  });
});

const PR5 = '{"kind":"pr","number":5,"run":1}';

/** An api that answers every GET with the run's head and records each POST, route and body. */
function failureApi() {
  const posted: { route: string; body: unknown }[] = [];
  const api: Api = (method, route, body) => {
    if (method === 'POST') posted.push({ route, body });
    return { head_sha: 'a'.repeat(40) };
  };
  return { api, posted };
}

describe('main', () => {
  it('needs the settings, and BOT_PR_TOKEN', () => {
    const none = mkdtempSync(path.join(tmpdir(), 'app-'));
    vi.stubEnv('APP_ROOT', none);
    expect(() => main({})).toThrow(/no visual-review key/);
    app();
    const { api, posted } = failureApi();
    expect(() => main({ GITHUB_REPOSITORY: 'a/b', TARGET: PR5 }, { api })).toThrow(/BOT_PR_TOKEN is missing/);
    // The required check says why, rather than never reporting. This api can't answer for the rule,
    // so both names are posted.
    expect(posted).toEqual(
      ['PR / Visual changes', 'Visual changes'].map((context) => ({
        route: `repos/a/b/statuses/${'a'.repeat(40)}`,
        body: {
          state: 'failure',
          context,
          description: expect.stringMatching(/^Visual review failed: BOT_PR_TOKEN is missing/),
        },
      })),
    );
    expect(() =>
      main({ GITHUB_REPOSITORY: 'a/b', UPLOAD_TOKEN: 'bot', TARGET: PR5 }, { api, gh: () => 'jbhirsh\n' }),
    ).toThrow(/HANDOFF_DIR is missing/);
  });

  it("refuses a BOT_PR_TOKEN whose account gh can't name", () => {
    app();
    const { api } = failureApi();
    expect(() =>
      main(
        { GITHUB_REPOSITORY: 'a/b', UPLOAD_TOKEN: 'bot', HANDOFF_DIR: '/h', TARGET: PR5 },
        { api, gh: () => '  \n' },
      ),
    ).toThrow("BOT_PR_TOKEN's account couldn't be read");
  });

  it('keeps the first error when posting the failure status fails too', () => {
    app();
    const warn = vi.spyOn(console, 'error').mockImplementation(() => {});
    const api: Api = () => {
      throw new Error('HTTP 502');
    };
    expect(() => main({ GITHUB_REPOSITORY: 'a/b', TARGET: PR5 }, { api })).toThrow(/BOT_PR_TOKEN is missing/);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/Couldn't post the failure status.*502/));
  });

  it('posts with the Actions token, and says so, when the rule cannot be read', () => {
    app();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const sent: unknown[] = [];
    const api: Api = (method, route, _body, options) => {
      if (route.includes('/rules/branches/')) throw new Error('HTTP 403');
      if (method === 'POST') sent.push(options);
      return { head_sha: 'a'.repeat(40) };
    };
    expect(() => main({ GITHUB_REPOSITORY: 'a/b', TARGET: PR5, APP_TOKEN: 't' }, { api })).toThrow(/BOT_PR_TOKEN/);
    expect(sent).toEqual([undefined, undefined]);
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/Couldn't read the branch rule.*403/));
  });

  it('posts with the Actions token when the rule names no other app, though there is an app token', () => {
    app();
    const sent: unknown[] = [];
    const api: Api = (method, route, _body, options) => {
      if (route.includes('/rules/branches/')) return [];
      if (method === 'POST') sent.push(options);
      return { head_sha: 'a'.repeat(40) };
    };
    expect(() => main({ GITHUB_REPOSITORY: 'a/b', TARGET: PR5, APP_TOKEN: 't' }, { api })).toThrow(/BOT_PR_TOKEN/);
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.every((options) => options === undefined)).toBe(true);
  });

  it('posts no status for a mockup on an issue, which has no check to report', () => {
    app();
    const { api, posted } = failureApi();
    expect(() => main({ GITHUB_REPOSITORY: 'a/b', TARGET: '{"kind":"issue","number":9,"run":1}' }, { api })).toThrow(
      /BOT_PR_TOKEN is missing/,
    );
    expect(posted).toEqual([]);
  });

  it('says why on one line, cut to the 140 characters a status holds', () => {
    app();
    const prefix = 'Visual review failed: ';
    /** The status posted when gh fails with this message. */
    const described = (message: string) => {
      const { api, posted } = failureApi();
      const gh = () => {
        throw new Error(message);
      };
      expect(() =>
        main({ GITHUB_REPOSITORY: 'a/b', UPLOAD_TOKEN: 'bot', HANDOFF_DIR: '/h', TARGET: PR5 }, { api, gh }),
      ).toThrow(message);
      return (posted[0].body as { description: string }).description;
    };
    expect(described('gh failed:\n  HTTP 401\tBad  credentials')).toBe(`${prefix}gh failed: HTTP 401 Bad credentials`);
    // Digits, so the cut shows which end it keeps.
    const fits = '0123456789'.repeat(12).slice(0, 140 - prefix.length);
    expect(described(fits)).toBe(`${prefix}${fits}`);
    expect(described(`${fits}y`)).toBe(`${prefix}${fits.slice(0, -1)}…`);
    expect(described('z'.repeat(300))).toBe(`${prefix}${'z'.repeat(139 - prefix.length)}…`);
  });
});

const HEAD = 'a'.repeat(40);
const BASE = 'b'.repeat(40);
const MB = 'c'.repeat(40);
const REPO = 'jbhirsh/app';

/**
 * GitHub for a review of PR 5: run 1 changed a screen against main's run 2, main branch `trunk`.
 * Fakes routes, GraphQL and downloads with shots and manifest. Records calls.
 */
function changedScreen() {
  const routes: Record<string, unknown> = {
    [`GET repos/${REPO}/actions/runs/1`]: { id: 1, head_sha: HEAD, conclusion: 'success' },
    [`GET repos/${REPO}/actions/runs/1/artifacts?name=visual-shots&per_page=100&page=1`]: {
      artifacts: [{ expired: false }],
    },
    [`GET repos/${REPO}/actions/runs/2/artifacts?name=visual-shots&per_page=100&page=1`]: {
      artifacts: [{ expired: false }],
    },
    [`GET repos/${REPO}/pulls/5`]: { head: { sha: HEAD }, body: 'Mine.' },
    [`GET repos/${REPO}/pulls/5/commits?per_page=100&page=1`]: [{ sha: HEAD }],
    [`GET repos/${REPO}/compare/${BASE}...trunk`]: { status: 'ahead' },
    [`GET repos/${REPO}/compare/trunk...${HEAD}`]: { merge_base_commit: { sha: MB } },
    [`GET repos/${REPO}/compare/${MB}...${BASE}`]: { status: 'ahead' },
    [`GET repos/${REPO}/actions/workflows/visual.yml/runs?event=push&branch=trunk&head_sha=${BASE}&per_page=10`]: {
      workflow_runs: [{ id: 2, status: 'completed' }],
    },
    [`GET repos/${REPO}/issues/5/comments?per_page=100&page=1`]: [],
    [`GET repos/${REPO}/commits/${HEAD}/statuses?per_page=100&page=1`]: [],
    [`POST repos/${REPO}/statuses/${HEAD}`]: {},
  };
  const posted: unknown[] = [];
  const api: Api = (method, route, body) => {
    const key = `${method} ${route}`;
    if (route.includes('/contents/visual-coverage.json')) throw new Error('gh: Not Found (HTTP 404)');
    if (route.includes('/rules/branches/')) return [];
    if (route.includes('/pulls/5/files')) return [];
    if (!(key in routes)) throw new Error(`unexpected ${key}`);
    if (method === 'POST') posted.push(body);
    return routes[key];
  };
  const shots: Record<string, Buffer> = { '1': testPng(10, 10, 5), '2': testPng() };
  const calls: [string, string[]][] = [];
  const gh = (token: string, args: string[]) => {
    calls.push([token, args]);
    if (args[1] === 'user') return 'jbhirsh\n';
    if (args[1] === 'graphql') return PULL;
    if (args[0] === 'run' && args[1] === 'download') {
      const dir = args[args.length - 1];
      mkdirSync(path.join(dir, 'shots'), { recursive: true });
      writeFileSync(path.join(dir, 'shots/a.png'), shots[args[2]]);
      const manifest = {
        version: 1,
        sha: HEAD,
        base: BASE,
        event: 'pull_request',
        mockupIssue: null,
      };
      if (args[2] === '1') writeFileSync(path.join(dir, 'visual-shots.json'), JSON.stringify(manifest));
      return '';
    }
    throw new Error(`unexpected gh ${args.join(' ')}`);
  };
  return { api, gh, calls, posted };
}

describe('main, against a fake gh', () => {
  it('wires each call to the right token and command', () => {
    app();
    const output = stepOutputs();
    vi.stubEnv('GITHUB_OUTPUT', output.file);
    const calls: [string, string[]][] = [];
    const gh = (token: string, args: string[]) => {
      calls.push([token, args]);
      if (args[1] === 'user') return 'jbhirsh\n';
      if (args[1] === 'graphql') return PULL;
      return '';
    };
    const api: Api = (method, route) => {
      if (route.endsWith('/actions/runs/1')) {
        return { id: 1, head_sha: 'a'.repeat(40), conclusion: 'success' };
      }
      if (route.includes('/artifacts')) return { artifacts: [] };
      if (route.endsWith('/pulls/5')) return { head: { sha: 'a'.repeat(40) }, body: '' };
      if (route.includes('/pulls/5/commits')) return [];
      if (route.includes('/statuses?') || route.includes('/rules/branches/')) return [];
      if (route.includes('/jobs')) return { jobs: [] };
      if (route.includes('/comments')) return [];
      if (route.includes('/files')) return [];
      if (route.includes('/status')) return { statuses: [] };
      if (method === 'POST') return {};
      throw new Error(route);
    };
    expect(
      main(
        {
          GITHUB_REPOSITORY: 'jbhirsh/app',
          GH_TOKEN: 'actions',
          UPLOAD_TOKEN: 'bot',
          UPLOAD_LOGIN: 'jbhirsh',
          TARGET: PR5,
          HANDOFF_DIR: mkdtempSync(path.join(tmpdir(), 'handoff-')),
        },
        { gh, api },
      ),
    ).toBe(5);
    // UPLOAD_LOGIN names the account, so BOT_PR_TOKEN is never called. PR facts and earlier pushes
    // use the Actions token's GraphQL, with no download.
    const later = calls.map(([token, args]) => [token, args[1]]);
    expect(later.length).toBeGreaterThan(0);
    expect(later).toEqual(later.map(() => ['actions', 'graphql']));
    // No shots, so nothing to hand off.
    expect(output.read().handoff).toBe('false');
  });

  it("reads a tick from the job's event, and answers it without a download", () => {
    app({ workflow: 'visual.yml', job: 'visual', folders: ['shots'] });
    const github = changedScreen();
    const box = (mark: string) => `- [${mark}] **You:** Screens approved`;
    const event = path.join(mkdtempSync(path.join(tmpdir(), 'event-')), 'event.json');
    writeFileSync(
      event,
      JSON.stringify({ action: 'edited', changes: { body: { from: box(' ') } }, pull_request: { body: box('x') } }),
    );
    const body = blocks.write(
      box('x'),
      BOT,
      `${recordLine({ sha: HEAD, fingerprint: 'abcdef12', format: UPLOAD_FORMAT, layout: '00000000', run: 1, assets: [] })}\ntable`,
    );
    const posted: unknown[] = [];
    const api: Api = (method, route, sent) => {
      if (route === `repos/${REPO}/pulls/5`) return { head: { sha: HEAD }, body };
      if (route.startsWith(`repos/${REPO}/issues/5/events`)) return [];
      if (route === `repos/${REPO}/actions/runs/1`) {
        return { id: 1, head_sha: HEAD, updated_at: '2026-01-01T00:00:00Z' };
      }
      if (route.startsWith(`repos/${REPO}/commits/${HEAD}/statuses`)) {
        return [
          {
            id: 1,
            context: 'Visual changes',
            state: 'failure',
            description: '1 screen changed: tick "Screens approved" [vr:abcdef12@7+t]',
            creator: { login: 'github-actions[bot]' },
            created_at: '2026-01-02T00:00:00Z',
          },
        ];
      }
      if (method === 'POST') {
        posted.push(sent);
        return {};
      }
      return github.api(method, route, sent);
    };
    main(
      {
        GITHUB_REPOSITORY: REPO,
        GH_TOKEN: 'actions',
        UPLOAD_TOKEN: 'bot',
        UPLOAD_LOGIN: 'jbhirsh',
        DEFAULT_BRANCH: 'trunk',
        TARGET: PR5,
        HANDOFF_DIR: path.join(mkdtempSync(path.join(tmpdir(), 'handoff-')), 'out'),
        GITHUB_EVENT_NAME: 'pull_request',
        GITHUB_EVENT_PATH: event,
      },
      { gh: github.gh, api },
    );
    expect(posted).toEqual([
      {
        state: 'success',
        context: 'PR / Visual changes',
        description: '1 screen changed, approved',
        target_url: `https://github.com/${REPO}/actions/runs/1#vr:abcdef12@7+t`,
      },
    ]);
    expect(github.calls).toEqual([]);
  });

  const BOX = (mark: string) => `- [${mark}] **You:** Screens approved`;
  const EDIT = { action: 'edited', changes: { body: { from: BOX(' ') } }, pull_request: { body: BOX('x') } };
  const DESCRIBED = { workflow_run: { path: '.github/workflows/pr-changes.yml' } };

  it.each([
    ['pull_request', EDIT, true, true],
    ['pull_request_target', EDIT, true, true],
    ['workflow_run', DESCRIBED, true, true],
    ['workflow_run', { workflow_run: { path: '.github/workflows/visual.yml' } }, true, false],
    ['push', EDIT, true, false],
    ['', EDIT, true, false],
    ['pull_request', EDIT, false, false],
  ])('takes a %s event for a tick only when it may be one (%#)', (name, payload, hasPath, expected) => {
    app({ workflow: 'visual.yml', job: 'visual', folders: ['shots'] });
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'event-')), 'event.json');
    writeFileSync(file, JSON.stringify(payload));
    expect(tickedBy({ GITHUB_EVENT_NAME: name || undefined, GITHUB_EVENT_PATH: hasPath ? file : undefined })).toBe(
      expected,
    );
  });

  it('hands off what changed into HANDOFF_DIR, and says so', () => {
    app({ workflow: 'visual.yml', job: 'visual', folders: ['shots'] });
    const output = stepOutputs();
    vi.stubEnv('GITHUB_OUTPUT', output.file);
    const github = changedScreen();
    const dir = path.join(mkdtempSync(path.join(tmpdir(), 'handoff-')), 'out');
    expect(
      main(
        {
          GITHUB_REPOSITORY: REPO,
          GH_TOKEN: 'actions',
          UPLOAD_TOKEN: 'bot',
          DEFAULT_BRANCH: 'trunk',
          TARGET: PR5,
          HANDOFF_DIR: dir,
        },
        { gh: github.gh, api: github.api },
      ),
    ).toBe(5);
    const handoff = JSON.parse(readFileSync(path.join(dir, 'attach.json'), 'utf8')) as Handoff;
    expect(handoff).toMatchObject({ version: 1, kind: 'pr', number: 5, head: HEAD, run: 1 });
    expect(handoff.pictures.length).toBeGreaterThan(0);
    for (const name of handoff.pictures) expect(existsSync(path.join(dir, name))).toBe(true);
    expect(output.read().handoff).toBe('true');
    // A person's PR with its box open: the check waits for the owner's tick.
    expect(github.posted).toEqual([
      {
        state: 'failure',
        context: 'PR / Visual changes',
        description: expect.stringMatching(/^1 screen changed: tick "Screens approved"/),
        target_url: expect.stringMatching(/\/actions\/runs\/1#vr:\w+@\d+\+t~\w+$/),
      },
    ]);
    expect(github.calls.filter(([token]) => token !== 'actions')).toEqual([['bot', ['api', 'user', '--jq', '.login']]]);
  });
});

describe('main, running gh itself', () => {
  /**
   * A gh first on PATH naming BOT_PR_TOKEN's account and answering Actions-token GraphQL, failing
   * other tokens or commands.
   */
  function fakeGh() {
    const dir = mkdtempSync(path.join(tmpdir(), 'fake-gh-'));
    const gh = path.join(dir, 'gh');
    writeFileSync(
      gh,
      [
        '#!/bin/sh',
        'case "$GH_TOKEN $1 $2" in',
        '  "bot api user") echo jbhirsh ;;',
        `  "actions api graphql") cat <<'EOF'`,
        PULL,
        'EOF',
        '    ;;',
        '  *) echo "unexpected: $GH_TOKEN $*" >&2; exit 3 ;;',
        'esac',
        '',
      ].join('\n'),
    );
    chmodSync(gh, 0o755);
    vi.stubEnv('PATH', `${dir}${path.delimiter}${process.env.PATH}`);
  }

  it('runs gh with each token, reading what it prints', () => {
    app();
    fakeGh();
    const output = stepOutputs();
    vi.stubEnv('GITHUB_OUTPUT', output.file);
    const api: Api = (method, route) => {
      if (route.endsWith('/actions/runs/1')) {
        return { id: 1, head_sha: HEAD, conclusion: 'success' };
      }
      if (route.includes('/artifacts')) return { artifacts: [] };
      if (route.endsWith('/pulls/5')) return { head: { sha: HEAD }, body: '' };
      if (route.includes('/pulls/5/commits')) return [];
      if (route.includes('/statuses?') || route.includes('/rules/branches/')) return [];
      if (route.includes('/comments')) return [];
      if (method === 'POST') return {};
      throw new Error(route);
    };
    expect(
      main(
        {
          GITHUB_REPOSITORY: REPO,
          GH_TOKEN: 'actions',
          UPLOAD_TOKEN: 'bot',
          TARGET: PR5,
          HANDOFF_DIR: mkdtempSync(path.join(tmpdir(), 'handoff-')),
        },
        { api },
      ),
    ).toBe(5);
    expect(output.read().handoff).toBe('false');
  });
});

describe('node visual-review/run.ts, in this process', () => {
  // Its command line, run in process for coverage and Stryker (lib/test-script.ts): main on the
  // given environment.
  it('runs the review on its environment', async () => {
    await expect(
      runAsScript(path.join(import.meta.dirname, 'run.ts'), [], {
        APP_ROOT: app(),
        TARGET: '{"kind":"x"}',
      }),
    ).rejects.toThrow(/not a review target/);
  });
});

describe('gitHubIo', () => {
  let calls: [string, string[]][];
  let told: number;
  const dir = mkdtempSync(path.join(tmpdir(), 'handoff-'));
  const io = (
    answer: (args: string[]) => string,
    env: Record<string, string> = {
      DEFAULT_BRANCH: 'trunk',
      UPLOAD_LOGIN: 'jbhirsh',
    },
    handoffDir = path.join(dir, 'out'),
  ) => {
    calls = [];
    told = 0;
    return gitHubIo({
      env,
      repo: 'jbhirsh/app',
      token: 'actions',
      gh: (token, args) => {
        calls.push([token, args]);
        return answer(args);
      },
      api: (method, route) =>
        route.includes('/runs/3/')
          ? { artifacts: [{ expired: false }] }
          : route.includes('/runs/4/')
            ? { artifacts: [{ expired: true }] }
            : { artifacts: [] },
      handoffDir,
      handedOff: () => {
        told++;
      },
    });
  };

  it('writes the hand-off and its pictures where the action uploads them', () => {
    const g = io(() => '');
    expect(g.main).toBe('trunk');
    expect(g.uploader).toBe('jbhirsh');
    const handoff = { version: 1, pictures: ['01.png'] } as unknown as Handoff;
    g.handoff(handoff, [{ name: '01.png', bytes: Buffer.from('png') }]);
    expect(readFileSync(path.join(dir, 'out', '01.png'), 'utf8')).toBe('png');
    expect(JSON.parse(readFileSync(path.join(dir, 'out', 'attach.json'), 'utf8'))).toEqual(handoff);
    expect(told).toBe(1);
    expect(calls).toEqual([]);
  });

  it('downloads with the Actions token, and asks GraphQL with typed variables', () => {
    const g = io((args) => (args[1] === 'graphql' ? '{"data":{"x":1}}' : ''));
    expect(g.artifact(3, '/d')).toBe('ok');
    expect(calls[0]).toEqual([
      'actions',
      ['run', 'download', '3', '--repo', 'jbhirsh/app', '--name', 'visual-shots', '--dir', '/d'],
    ]);
    expect(g.graphql('q', { owner: 'a', number: 5 })).toEqual({ x: 1 });
    expect(calls[1][1]).toEqual(['api', 'graphql', '-f', 'query=q', '-f', 'owner=a', '-F', 'number=5']);
    expect(typeof g.now()).toBe('number');
    expect(g.artifact(4, '/d')).toBe('expired');
    expect(g.artifact(5, '/d')).toBe('none');
  });

  it('lets a failed download throw, never reading as no shots', () => {
    const g = io((args) => {
      if (args[0] === 'run') throw new Error('HTTP 502');
      return '';
    });
    expect(() => g.artifact(3, '/d')).toThrow(/502/);
  });

  it('names the default branch main when none is given', () => {
    const g = io(() => '', {});
    expect([g.main, g.uploader]).toEqual(['main', '']);
    // An event with no repository in its payload gives an empty default branch.
    expect(io(() => '', { DEFAULT_BRANCH: '' }).main).toBe('main');
  });

  it('makes the hand-off folder, its parents too, and writes into it again', () => {
    const deep = path.join(dir, 'a', 'b');
    const g = io(() => '', undefined, deep);
    const handoff = { version: 1, pictures: [] } as unknown as Handoff;
    g.handoff(handoff, []);
    g.handoff(handoff, [{ name: '02.png', bytes: Buffer.from('two') }]);
    expect(readFileSync(path.join(deep, '02.png'), 'utf8')).toBe('two');
    expect(JSON.parse(readFileSync(path.join(deep, 'attach.json'), 'utf8'))).toEqual(handoff);
    expect(told).toBe(2);
  });

  it('reads the PR through enable.ts with the Actions token', () => {
    const g = io((args) =>
      args[1] === 'view'
        ? JSON.stringify({
            state: 'CLOSED',
            author: { login: 'app/dependabot' },
            headRefName: 'dependabot/npm_and_yarn/x',
            autoMergeRequest: null,
          })
        : '',
    );
    expect(g.enable(7)).toMatch(/^#7: /);
    expect(calls[0][0]).toBe('actions');
    expect(calls[0][1].slice(0, 4)).toEqual(['pr', 'view', '7', '--repo']);
    expect(calls[0][1][4]).toBe('jbhirsh/app');
  });

  it('turns auto-merge on with BOT_PR_TOKEN, reading with the Actions token', () => {
    const g = io(
      (args) =>
        args[1] === 'view'
          ? JSON.stringify({
              state: 'OPEN',
              author: { login: 'app/dependabot' },
              headRefName: 'dependabot/npm_and_yarn/x',
              autoMergeRequest: null,
            })
          : '',
      { UPLOAD_TOKEN: 'bot', UPLOAD_LOGIN: 'jbhirsh' },
    );
    expect(g.enable(7)).toBe('#7: turning auto-merge on');
    const merges = calls.filter(([, args]) => args[1] === 'merge');
    expect(merges).toEqual([['bot', ['pr', 'merge', '7', '--repo', 'jbhirsh/app', '--auto', '--rebase']]]);
    expect(calls.filter(([token]) => token === 'bot')).toHaveLength(1);
  });

  it('tells the time in whole seconds', () => {
    vi.useFakeTimers({ now: 1_700_000_000_999 });
    expect(io(() => '').now()).toBe(1_700_000_000);
  });
});

describe('run', () => {
  it('asks for no page without the runtime token, and runs the review as before', async () => {
    app();
    const { api } = failureApi();
    await expect(run({ GITHUB_REPOSITORY: 'a/b', TARGET: PR5 }, { api })).rejects.toThrow(/BOT_PR_TOKEN is missing/);
  });
});

describe('run, with the runtime token', () => {
  const env = {
    ACTIONS_RUNTIME_TOKEN: 't',
    ACTIONS_RESULTS_URL: 'u',
    HANDOFF_DIR: '/h',
    GITHUB_REPOSITORY: 'o/r',
    GITHUB_RUN_ID: '5',
    GITHUB_RUN_ATTEMPT: '2',
  };
  const asks = (_: unknown, seams: Parameters<typeof main>[1] = {}) => seams.page?.({ number: 1 } as never);
  const ran = async (from: Record<string, string | undefined>, api?: Api) => {
    const added: unknown[] = [];
    await run(from, api ? { api } : {}, {
      review: asks as unknown as typeof main,
      add: async (a) => void added.push(a),
    });
    return added;
  };

  it('adds each page the review asked for, with where to put it', async () => {
    const api: Api = () => ({});
    expect(await ran(env, api)).toEqual([
      { request: { number: 1 }, handoffDir: '/h', repo: 'o/r', runId: '5', attempt: '2', api },
    ]);
    expect(await ran(env)).toMatchObject([{ api: expect.any(Function) }]);
  });

  it('adds none unless both halves of the token are there', async () => {
    expect(await ran({ ...env, ACTIONS_RUNTIME_TOKEN: undefined })).toEqual([]);
    expect(await ran({ ...env, ACTIONS_RESULTS_URL: '' })).toEqual([]);
  });
});

describe("the rule's source", () => {
  const rules = [{ parameters: { required_status_checks: [{ context: 'Visual changes', integration_id: 424242 }] } }];

  it.each([
    [{}, 'main'],
    [{ DEFAULT_BRANCH: 'trunk' }, 'trunk'],
  ])('reads the default branch’s rule once, given %j', (env, branch) => {
    const routes: string[] = [];
    const api: Api = (_method, route) => {
      routes.push(route);
      return rules;
    };
    const io = gitHubIo({ env, repo: 'o/r', token: '', gh: () => '', api, handoffDir: '', handedOff: () => {} });
    expect([io.statusApp?.(), io.statusApp?.()]).toEqual([424242, 424242]);
    expect(routes).toEqual([`repos/o/r/rules/branches/${branch}?per_page=100&page=1`]);
    expect(io).not.toHaveProperty('appToken');
    expect(io).not.toHaveProperty('page');
  });

  it('holds the app token when the job has one', () => {
    const page = () => {};
    const io = gitHubIo({
      env: { APP_TOKEN: 't' },
      repo: 'o/r',
      token: '',
      gh: () => '',
      api: () => [],
      handoffDir: '',
      handedOff: () => {},
      page,
    });
    expect(io.appToken).toBe('t');
    expect(io.page).toBe(page);
  });

  it.each([
    [{}, 'main', {}],
    [{ DEFAULT_BRANCH: 'trunk', APP_TOKEN: 't' }, 'trunk', { token: 't' }],
  ])('posts the failure status from it too, given %j', (env, branch, options) => {
    app();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const routes: string[] = [];
    const sent: unknown[][] = [];
    const api: Api = (...args) => {
      const [method, route] = args;
      if (method === 'POST') sent.push(args);
      else routes.push(route);
      return route.includes('/rules/') ? rules : { head_sha: 'a'.repeat(40) };
    };
    expect(() => main({ ...env, GITHUB_REPOSITORY: 'a/b', TARGET: PR5 }, { api })).toThrow(/BOT_PR_TOKEN/);
    expect(routes.at(-1)).toBe(`repos/a/b/rules/branches/${branch}?per_page=100&page=1`);
    // the rule names the old name, so both are posted, each the same way
    expect(sent.map((args) => (args[2] as { context: string }).context)).toEqual([
      'PR / Visual changes',
      'Visual changes',
    ]);
    expect(sent.map((args) => args[3])).toEqual(Array(2).fill('token' in options ? options : undefined));
  });
});
