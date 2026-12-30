import { describe, expect, it } from 'vitest';
import { main } from './row.ts';
import type { Api, ApiOptions } from '../lib/comment.ts';

const env = {
  REPO: 'o/r',
  SHA: 'abc',
  BRANCH: 'main',
  CONTEXT: 'Shots',
  STATE: 'success',
  DESCRIPTION: 'taken, comparing them',
  TARGET_URL: 'https://run',
  APP_TOKEN: 'app',
};

type Post = { context: string; state: string; description: string; target_url: string; token: string | undefined };

/** A rule requiring `checks`, and what was posted. `refuses` throws for the app's token. */
function github(checks: { context: string; integration_id?: number }[] | null, refuses = false) {
  const posts: Post[] = [];
  const lines: string[] = [];
  const api: Api = (method, route, body, options?: ApiOptions) => {
    if (method !== 'POST') {
      if (!checks) throw new Error('HTTP 500');
      return [{ parameters: { required_status_checks: checks } }];
    }
    if (refuses && options?.token) throw new Error('HTTP 403');
    expect(route).toBe('repos/o/r/statuses/abc');
    posts.push({ ...(body as Omit<Post, 'token'>), token: options?.token });
    return {};
  };
  return { api, posts, lines, log: (line: string) => lines.push(line) };
}

/** An API that fails every POST, after `tried` hears of it. */
const refusesPosts =
  (tried: () => void): Api =>
  (method) => {
    if (method !== 'POST') return [];
    tried();
    throw new Error('HTTP 500');
  };

describe('the run’s row', () => {
  it('posts the old row while the rule requires it, and never passes the verdict’s', () => {
    const hub = github([{ context: 'Shots' }, { context: 'Visual changes', integration_id: 42 }]);
    main(env, hub.api, hub.log);
    expect(hub.posts).toEqual([
      expect.objectContaining({
        context: 'Shots',
        state: 'success',
        description: 'Screenshots: taken, comparing them',
      }),
      {
        context: 'PR / Visual changes',
        state: 'pending',
        description: 'Screenshots: taken, comparing them',
        target_url: 'https://run',
        token: 'app',
      },
    ]);
  });

  it('posts the verdict’s row alone once the rule drops the old one', () => {
    const hub = github([{ context: 'PR / Visual changes', integration_id: 42 }]);
    main({ ...env, STATE: 'failure', DESCRIPTION: 'the run failed' }, hub.api, hub.log);
    expect(hub.posts).toEqual([
      expect.objectContaining({ context: 'PR / Visual changes', state: 'failure', token: 'app' }),
    ]);
  });

  it('never passes the verdict’s row, where the caller names it as the run’s own', () => {
    for (const checks of [[{ context: 'PR / Visual changes' }], null]) {
      const hub = github(checks);
      main({ ...env, CONTEXT: 'PR / Visual changes' }, hub.api, hub.log);
      expect(hub.posts.map((p) => [p.context, p.state])).toEqual([['PR / Visual changes', 'pending']]);
    }
  });

  it('posts with the Actions token where the rule names no app, or there is no app token', () => {
    for (const [checks, extra] of [
      [[{ context: 'PR / Visual changes' }], {}],
      [[{ context: 'PR / Visual changes', integration_id: 42 }], { APP_TOKEN: '' }],
    ] as const) {
      const hub = github([...checks]);
      main({ ...env, ...extra }, hub.api, hub.log);
      expect(hub.posts.map((p) => p.token)).toEqual([undefined]);
    }
  });

  it('passes the verdict’s row at once, under each name, when no screen can change', () => {
    const hub = github([{ context: 'Shots' }, { context: 'Visual changes', integration_id: 42 }]);
    main({ ...env, STATE: 'pending', DESCRIPTION: 'taking them', SCREENS: 'false' }, hub.api, hub.log);
    expect(hub.posts.map((p) => [p.context, p.state, p.description])).toEqual([
      ['Shots', 'pending', 'Screenshots: taking them'],
      ['PR / Visual changes', 'success', 'No screens taken'],
      ['Visual changes', 'success', 'No screens taken'],
    ]);
  });

  it('still waits on the screenshots when a screen can change, or nobody asked', () => {
    for (const SCREENS of ['true', '']) {
      const hub = github([{ context: 'PR / Visual changes' }]);
      main({ ...env, STATE: 'pending', SCREENS }, hub.api, hub.log);
      expect(hub.posts.map((p) => p.state)).toEqual(['pending']);
    }
  });

  it('passes it too when a run with no screens ends', () => {
    const hub = github([{ context: 'PR / Visual changes' }]);
    main({ ...env, SCREENS: 'false' }, hub.api, hub.log);
    expect(hub.posts.map((p) => [p.state, p.description])).toEqual([['success', 'No screens taken']]);
  });

  it('says a failure under each name, though no screen can change', () => {
    const hub = github([{ context: 'Visual changes' }]);
    main({ ...env, STATE: 'failure', DESCRIPTION: 'the run failed', SCREENS: 'false' }, hub.api, hub.log);
    expect(hub.posts.map((p) => [p.context, p.state, p.description])).toEqual([
      ['PR / Visual changes', 'failure', 'Screenshots: the run failed'],
      ['Visual changes', 'failure', 'Screenshots: the run failed'],
    ]);
  });

  it('falls back to the Actions token when the app’s is refused', () => {
    const hub = github([{ context: 'PR / Visual changes', integration_id: 42 }], true);
    main(env, hub.api, hub.log);
    expect(hub.posts.map((p) => p.token)).toEqual([undefined]);
    expect(hub.lines.join()).toContain('the Actions token does');
  });

  it('says so when the rule takes the row only from the app and there is no token', () => {
    const hub = github([{ context: 'PR / Visual changes', integration_id: 42 }]);
    main({ ...env, APP_TOKEN: '' }, hub.api, hub.log);
    expect(hub.lines.join()).toContain('only from app 42, and there is no token for it');
    const unpinned = github([{ context: 'PR / Visual changes' }]);
    main({ ...env, APP_TOKEN: '' }, unpinned.api, unpinned.log);
    expect(unpinned.lines).toEqual([]);
  });

  it('doesn’t retry, or blame the app’s token, where it posted with the Actions one', () => {
    const lines: string[] = [];
    let tries = 0;
    const api = refusesPosts(() => (tries += 1));
    expect(() => main(env, api, (line) => lines.push(line))).toThrow('HTTP 500');
    expect(tries).toBe(1);
    expect(lines).toEqual([]);
  });

  it('posts both rows when the rule can’t be read', () => {
    const hub = github(null);
    main(env, hub.api, hub.log);
    expect(hub.posts.map((p) => p.context)).toEqual(['Shots', 'PR / Visual changes']);
    expect(hub.posts.at(-1)?.token).toBe('app');
    expect(hub.lines.join()).toContain('both rows are posted');
  });

  it('passes under both verdict names when the rule can’t be read and no screen can change', () => {
    const hub = github(null);
    main({ ...env, SCREENS: 'false' }, hub.api, hub.log);
    expect(hub.posts.map((p) => p.context)).toEqual(['Shots', 'PR / Visual changes', 'Visual changes']);
  });

  it('fails at once when the Actions token can’t post, with no second try', () => {
    let tries = 0;
    const api = refusesPosts(() => (tries += 1));
    expect(() => main({ ...env, APP_TOKEN: '' }, api, () => {})).toThrow('HTTP 500');
    expect(tries).toBe(1);
  });
});
