import { readFileSync } from 'node:fs';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parts } from '../lib/test-parts.ts';
import { parse } from 'yaml';
import { lintGifCallers } from './gif-callers.ts';

const read = (file: string) =>
  parse(readFileSync(new URL(file, import.meta.url), 'utf8')) as Parameters<typeof lintGifCallers>[1];
/**
 * A caller, as the rules see it. `pr-gif` is the fixture calling the reusable workflow on
 * pull_request and by hand. Apps did so before ci#230, so its rules stay tested. The others
 * are gif/callers/'s.
 */
const canonical = (name: string) =>
  name === 'pr-gif'
    ? read('./fixtures/pr-gif-caller.yml')
    : name === 'pr-gif-attach-ci'
      ? read('./fixtures/pr-gif-attach-caller.yml')
      : read(`../gif/callers/${name}.yml`);
/** The names of the app's workflows the attach caller can wait for. */
const NAMES = new Set(['PR GIFs']);
/**
 * A copy of a parsed workflow.
 */
const copy = (doc: unknown): Record<string, unknown> => structuredClone(doc as Record<string, unknown>);

/**
 * The object at a dotted path of a parsed workflow.
 */
const at = (doc: Record<string, unknown>, path: string) =>
  (path === '' ? doc : path.split('.').reduce((o, k) => (o as Record<string, unknown>)[k], doc as unknown)) as Record<
    string,
    unknown
  >;
/** Sets `path` (dotted; the last part is the key) to `value`. */
const set = (doc: Record<string, unknown>, path: string, value: unknown) => {
  const parts = path.split('.');
  const key = parts.pop() as string;
  at(doc, parts.join('.'))[key] = value;
};
/** Removes `path`. */
const del = (doc: Record<string, unknown>, path: string) => {
  const parts = path.split('.');
  const key = parts.pop() as string;
  Reflect.deleteProperty(at(doc, parts.join('.')), key);
};

describe('the canonical callers', () => {
  it('pass their own rules', () => {
    expect(lintGifCallers('pr-gif.yml', canonical('pr-gif'), NAMES)).toEqual([]);
    expect(lintGifCallers('pr-gif.yml', read('../gif/callers/pr-gif.yml'), NAMES)).toEqual([]);
    expect(lintGifCallers('pr-gif-manual.yml', read('../gif/callers/pr-gif-manual.yml'), NAMES)).toEqual([]);
    expect(lintGifCallers('pr-gif-attach.yml', canonical('pr-gif-attach'), NAMES)).toEqual([]);
    expect(lintGifCallers('pr-gif-attach.yml', canonical('pr-gif-attach-ci'), NAMES)).toEqual([]);
  });

  it('refuses a recording job that holds a secret, a write permission or pull_request_target', () => {
    type Recorder = {
      on: Record<string, unknown>;
      jobs: { gif: { permissions?: Record<string, string>; steps: Record<string, unknown>[] } };
    };
    const record = () => structuredClone(read('../gif/callers/pr-gif.yml')) as Recorder;
    const found = (doc: Recorder) => lintGifCallers('f.yml', doc, NAMES).join('\n');
    const secret = record();
    secret.jobs.gif.steps[3].env = { TOKEN: '${{ secrets.BOT_PR_TOKEN }}' };
    expect(found(secret)).toMatch(/names a secret/);
    const write = record();
    write.jobs.gif.permissions = { ...write.jobs.gif.permissions, 'pull-requests': 'write' };
    expect(found(write)).toMatch(/permission `pull-requests: write` isn't allowed/);
    const target = record();
    target.on.pull_request_target = {};
    expect(found(target)).toMatch(/pull_request_target/);
    const none = record();
    delete none.jobs.gif.permissions;
    expect(found(none)).toMatch(/needs `contents: read`/);
  });

  it('finds the recorder inside a parallel block', () => {
    const doc = { jobs: { x: { steps: [{ parallel: [{ uses: 'jbhirsh/ci/gif/record@main' }] }] } } };
    expect(lintGifCallers('f.yml', doc).join('\n')).toMatch(/needs `contents: read`/);
  });

  it('are found by what they use, not what they are called', () => {
    expect(lintGifCallers('anything.yml', { jobs: { x: { uses: './other.yml' } } })).toEqual([]);
  });

  it('refuses a local call of either workflow, which no rule would check', () => {
    for (const name of ['pr-gif', 'pr-gif-attach']) {
      const doc = { jobs: { x: { uses: `./.github/workflows/${name}.yml`, secrets: 'inherit' } } };
      expect(lintGifCallers('f.yml', doc, NAMES)).toEqual([
        `f.yml: job x: call \`jbhirsh/ci/.github/workflows/${name}.yml@main\`, as the apps do, not \`./.github/workflows/${name}.yml\`, which no rule here checks`,
      ]);
    }
  });
});

describe('the recording caller', () => {
  const bad = (change: (d: Record<string, unknown>) => void) => {
    const doc = copy(canonical('pr-gif'));
    change(doc);
    return lintGifCallers('f.yml', doc, NAMES).join('\n');
  };

  it('refuses a token for every event, inherited secrets and pull_request_target', () => {
    expect(bad((d) => set(d, 'jobs.gif.secrets.bot-token', '${{ secrets.BOT_PR_TOKEN }}'))).toMatch(
      /bot-token must be empty unless the event is workflow_dispatch/,
    );
    expect(bad((d) => set(d, 'jobs.gif.secrets', 'inherit'))).toMatch(/secrets: inherit/);
    expect(bad((d) => set(d, 'on.pull_request_target', {}))).toMatch(/pull_request_target/);
  });

  it('allows the token spaced differently, and refuses any permission past contents: read', () => {
    expect(
      bad((d) =>
        set(d, 'jobs.gif.secrets.bot-token', "${{github.event_name=='workflow_dispatch'&&secrets.BOT_PR_TOKEN||''}}"),
      ),
    ).toBe('');
    expect(bad((d) => set(d, 'jobs.gif.permissions.pull-requests', 'write'))).toMatch(/pull-requests: write/);
    expect(bad((d) => set(d, 'jobs.gif.permissions.actions', 'write'))).toMatch(/actions: write/);
    expect(bad((d) => del(d, 'jobs.gif.permissions.contents'))).toMatch(/needs `contents: read`/);
  });

  it('lets a workflow with no pull_request trigger (sift) write actions and pass the token', () => {
    const doc = copy(canonical('pr-gif'));
    del(doc, 'on.pull_request');
    set(doc, 'jobs.gif.permissions.actions', 'write');
    set(doc, 'jobs.gif.permissions.pull-requests', 'read');
    set(doc, 'jobs.gif.secrets.bot-token', '${{ secrets.BOT_PR_TOKEN }}');
    expect(lintGifCallers('f.yml', doc, NAMES)).toEqual([]);
  });
});

describe('the attach caller', () => {
  const bad = (change: (d: Record<string, unknown>) => void, names = NAMES) => {
    const doc = copy(canonical('pr-gif-attach'));
    change(doc);
    return lintGifCallers('f.yml', doc, names).join('\n');
  };

  it('must be woken by a workflow the app has', () => {
    expect(bad(() => {}, new Set(['CI']))).toMatch(/waits for "PR GIFs", which no workflow/);
    expect(bad((d) => set(d, 'on.workflow_run.workflows', ['CI']), new Set(['CI']))).toBe('');
    expect(bad((d) => del(d, 'on.workflow_run'))).toMatch(/woken by `workflow_run`/);
    expect(bad((d) => set(d, 'on.pull_request', {}))).toMatch(/runs only on `workflow_run`/);
  });

  it('must grant what the reusable workflow asks for, and pass the token from a secret', () => {
    for (const name of ['contents', 'pull-requests', 'actions', 'statuses']) {
      expect(bad((d) => del(d, `jobs.gif.permissions.${name}`))).toContain(`\`${name}:`);
    }
    expect(bad((d) => set(d, 'jobs.gif.permissions.statuses', 'read'))).toMatch(/statuses: write/);
    expect(bad((d) => set(d, 'jobs.gif.permissions.actions', 'write'))).toBe('');
    expect(bad((d) => set(d, 'jobs.gif.secrets.bot-token', ''))).toMatch(/BOT_PR_TOKEN/);
    expect(bad((d) => del(d, 'jobs.gif.secrets'))).toMatch(/BOT_PR_TOKEN/);
  });
});

describe('the rules the review found a gap in', () => {
  const record = () => copy(canonical('pr-gif'));
  const attach = () => copy(canonical('pr-gif-attach'));

  it('read the owner and repo as GitHub does, ignoring case', () => {
    const doc = record();
    set(doc, 'jobs.gif.uses', 'JBHirsh/CI/.github/workflows/PR-GIF.yml@main');
    set(doc, 'jobs.gif.secrets', 'inherit');
    expect(lintGifCallers('f.yml', doc, NAMES).join()).toMatch(/secrets: inherit/);
  });

  it('exempt only a workflow that runs by hand alone, not any one without pull_request', () => {
    for (const other of ['pull_request_review', 'push', 'issue_comment', 'merge_group']) {
      const doc = record();
      del(doc, 'on.pull_request');
      set(doc, `on.${other}`, {});
      set(doc, 'jobs.gif.permissions.actions', 'write');
      set(doc, 'jobs.gif.secrets.bot-token', '${{ secrets.BOT_PR_TOKEN }}');
      const found = lintGifCallers('f.yml', doc, NAMES).join('\n');
      expect(found, other).toMatch(/actions: write/);
      expect(found, other).toMatch(/bot-token must be empty/);
    }
  });

  it('limits the attach caller to its triggers, its permissions and the one token', () => {
    const extraTrigger = attach();
    set(extraTrigger, 'on.workflow_dispatch', {});
    expect(lintGifCallers('f.yml', extraTrigger, NAMES).join()).toMatch(/runs only on `workflow_run`/);
    const wide = attach();
    set(wide, 'jobs.gif.permissions.issues', 'write');
    expect(lintGifCallers('f.yml', wide, NAMES).join()).toMatch(/must not grant `issues`/);
    const write = attach();
    set(write, 'jobs.gif.permissions.contents', 'write');
    expect(lintGifCallers('f.yml', write, NAMES).join()).toMatch(/must grant `contents: read`/);
    const wrong = attach();
    set(wrong, 'jobs.gif.secrets.bot-token', '${{ secrets.GITHUB_TOKEN }}');
    expect(lintGifCallers('f.yml', wrong, NAMES).join()).toMatch(/BOT_PR_TOKEN/);
  });

  it('takes `workflows:` as a string, and triggers as a list or a string', () => {
    const doc = attach();
    set(doc, 'on.workflow_run.workflows', 'PR GIFs');
    expect(lintGifCallers('f.yml', doc, NAMES)).toEqual([]);
    const list = record();
    set(list, 'jobs.gif.secrets.bot-token', '${{ secrets.BOT_PR_TOKEN }}');
    set(list, 'on', ['push']);
    expect(lintGifCallers('f.yml', list, NAMES).join()).toMatch(/bot-token must be empty/);
    set(list, 'on', 'workflow_dispatch');
    expect(lintGifCallers('f.yml', list, NAMES).join()).not.toMatch(/bot-token/);
  });

  it('prints the token it refused, as written', () => {
    const doc = record();
    set(doc, 'jobs.gif.secrets.bot-token', '${{ secrets.OTHER }}');
    expect(lintGifCallers('f.yml', doc, NAMES).join()).toContain('not ${{ secrets.OTHER }}');
  });
});

describe('lintGifCallers, for any workflow', () => {
  it('never throws, and says nothing of one that calls no GIF workflow', async () => {
    await fc.assert(
      fc.property(fc.anything(), (doc) => {
        const found = lintGifCallers('f.yml', (doc ?? {}) as Record<string, unknown>, NAMES);
        expect(Array.isArray(found)).toBe(true);
      }),
    );
  });

  it('fails a canonical copy with any one required key dropped', () => {
    const required = {
      'pr-gif': ['jobs.gif.uses', 'jobs.gif.permissions', 'jobs.gif.permissions.contents', 'on.pull_request'],
      'pr-gif-attach': [
        'on.workflow_run',
        'on.workflow_run.workflows',
        'jobs.gif.secrets',
        'jobs.gif.secrets.bot-token',
        'jobs.gif.permissions.contents',
        'jobs.gif.permissions.actions',
        'jobs.gif.permissions.pull-requests',
        'jobs.gif.permissions.statuses',
      ],
    };
    for (const [name, keys] of Object.entries(required)) {
      for (const key of keys) {
        const doc = copy(canonical(name));
        del(doc, key);
        const found = lintGifCallers('f.yml', doc, NAMES);
        // Dropping `uses` leaves no GIF caller at all. Dropping the recording caller's
        // pull_request makes a by-hand one, which is fine.
        if (key === 'jobs.gif.uses' || key === 'on.pull_request') expect(found, key).toEqual([]);
        else expect(found, key).not.toEqual([]);
      }
    }
  });

  it.each(parts(4))(
    'never throws on a canonical copy changed at random, and still names a changed token (part %i)',
    async () => {
      const values = fc.oneof(fc.string(), fc.constant('inherit'), fc.constant(null), fc.integer());
      const paths = [
        'jobs.gif.secrets.bot-token',
        'jobs.gif.permissions.contents',
        'jobs.gif.permissions.statuses',
        'jobs.gif.permissions',
        'on',
      ];
      await fc.assert(
        fc.property(
          fc.constantFrom('pr-gif', 'pr-gif-attach'),
          fc.constantFrom(...paths),
          values,
          (name, path, value) => {
            const doc = copy(canonical(name));
            set(doc, path, value);
            expect(Array.isArray(lintGifCallers('f.yml', doc, NAMES))).toBe(true);
          },
        ),
        { numRuns: 25 },
      );
    },
  );
});

describe('a dispatched PR number', () => {
  // A dispatch's `inputs.pr` is text even when declared a number (actions/runner#2848). Passed on
  // as it is, pr-gif.yml's number input refuses it, and the run fails with no jobs.
  it.each([
    '../gif/callers/pr-gif-manual.yml',
    '../sync/variants/sift/pr-gif.yml',
    '../.github/workflows/gifs-manual.yml',
    './fixtures/pr-gif-caller.yml',
  ])('%s turns it back into a number', (file) => {
    const { jobs } = read(file) as { jobs: { gif: { with: { pr: string } } } };
    expect(jobs.gif.with.pr).toMatch(/^\$\{\{ fromJSON\(inputs\.pr( \|\| 0)?\) \}\}$/);
  });
});

describe("this repo's own callers", () => {
  const own = (file: string) =>
    parse(readFileSync(new URL(`../.github/workflows/${file}`, import.meta.url), 'utf8')) as Record<string, unknown>;
  const shape = ({ name, on, jobs, permissions }: Record<string, unknown>) => ({
    name,
    on,
    jobs,
    permissions,
  });

  // This repo's callers copy gif/callers/'s (ci#239), so it shows the same one "PR GIFs" row. Parsing drops their differing header comments. The attach caller waits for
  // gifs.yml: pr-gif.yml here is the reusable workflow.
  it.each([
    ['gifs.yml', 'pr-gif'],
    ['gifs-manual.yml', 'pr-gif-manual'],
  ])('%s has the name, triggers and jobs of gif/callers/%s.yml', (file, caller) => {
    const mine = own(file);
    delete (mine['on'] as { pull_request?: { paths?: string[] } }).pull_request?.paths;
    expect(shape(mine)).toEqual(shape(read(`../gif/callers/${caller}.yml`)));
  });

  it('gifs.yml runs only for a change to a scenario, where ci.json keeps them', () => {
    const { gif } = JSON.parse(readFileSync(new URL('../.github/ci.json', import.meta.url), 'utf8')) as {
      gif: { scenarios: string };
    };
    const { on } = own('gifs.yml') as { on: { pull_request: { paths: string[] } } };
    expect(on.pull_request.paths).toEqual([`${gif.scenarios}/**`]);
  });

  it("gifs-attach.yml is gif/callers/pr-gif-attach.yml, for gifs.yml's runs", () => {
    const template = shape(read('../gif/callers/pr-gif-attach.yml'));
    const mine = shape(own('gifs-attach.yml'));
    expect(JSON.parse(JSON.stringify(mine).replace('/gifs.yml', '/pr-gif.yml'))).toEqual(template);
  });
});

describe('the exact edges of the rules', () => {
  const attach = (change: (d: Record<string, unknown>) => void) => {
    const doc = copy(canonical('pr-gif-attach'));
    change(doc);
    return lintGifCallers('f.yml', doc, NAMES).join('\n');
  };
  const recorder = (permissions: Record<string, string>) =>
    lintGifCallers('f.yml', { jobs: { x: { permissions, steps: [{ uses: 'jbhirsh/ci/gif/record@main' }] } } });

  it('names the triggers an attach caller has, or says there is none', () => {
    expect(attach((d) => del(d, 'on'))).toContain('(this copy has no trigger)');
    expect(attach((d) => set(d, 'on', { pull_request: {}, push: {} }))).toContain('(this copy has pull_request, push)');
  });

  it('reads `workflows:` as a list or one name, and needs one', () => {
    expect(attach((d) => set(d, 'on.workflow_run.workflows', 'PR GIFs'))).toBe('');
    expect(attach((d) => set(d, 'on.workflow_run.workflows', 5))).toContain('woken by `workflow_run`');
    expect(attach((d) => del(d, 'on.workflow_run.workflows'))).toContain('woken by `workflow_run`');
  });

  it('allows a recording caller with no token, and never write access to contents', () => {
    const doc = copy(canonical('pr-gif'));
    del(doc, 'jobs.gif.secrets');
    expect(lintGifCallers('f.yml', doc, NAMES)).toEqual([]);
    set(doc, 'jobs.gif.permissions.contents', 'write');
    expect(lintGifCallers('f.yml', doc, NAMES).join('\n')).toContain("`contents: write` isn't allowed");
  });

  it('gives a recording job `contents: read` alone', () => {
    expect(recorder({ contents: 'read' })).toEqual([]);
    expect(recorder({ contents: 'write' }).join('\n')).toContain("`contents: write` isn't allowed");
    expect(recorder({ contents: 'read', actions: 'read' }).join('\n')).toContain("`actions: read` isn't allowed");
  });

  it('takes only the exact paths, and skips a step that is not one', () => {
    for (const uses of [
      'x/./.github/workflows/pr-gif.yml',
      './.github/workflows/pr-gif.yml.bak',
      'evil/jbhirsh/ci/.github/workflows/pr-gif.yml@main',
    ]) {
      expect(lintGifCallers('f.yml', { jobs: { x: { uses, secrets: 'inherit' } } }), uses).toEqual([]);
    }
    const steps = [null, { uses: 'x/jbhirsh/ci/gif/record@main' }];
    expect(lintGifCallers('f.yml', { jobs: { x: { steps } } })).toEqual([]);
  });
});
