import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { runAsScript } from './test-script.ts';
import type { Api } from './comment.ts';
import { main } from './post-status.ts';
import { fromSource, requiredApp } from './status-source.ts';

const APP = 424242;
const rules = (id: number | null | undefined, context = 'Visual changes') => [
  { type: 'deletion' },
  { type: 'required_status_checks', parameters: { required_status_checks: [{ context, integration_id: id }] } },
];

/** An api that lists `listed` as the branch's rules, and records each POST. */
function api(listed: unknown[]) {
  const posts: unknown[][] = [];
  const call: Api = (method, route, body, options) => {
    if (method === 'POST') posts.push([route, body, options]);
    else expect(route).toMatch(/^repos\/o\/r\/rules\/branches\/main\?/);
    return listed;
  };
  return { call, posts };
}

describe('requiredApp', () => {
  it('names the app the rule takes the status from, when it is not Actions', () => {
    expect(requiredApp(api(rules(APP)).call, 'o/r', 'main', 'Visual changes')).toBe(APP);
  });

  it('is undefined for Actions, for no source, for another status and for no rules', () => {
    for (const listed of [rules(15368), rules(null), rules(undefined), rules(APP, 'Other'), []]) {
      expect(requiredApp(api(listed).call, 'o/r', 'main', 'Visual changes')).toBeUndefined();
    }
  });
});

describe('fromSource', () => {
  const status = (login: string, id: number) => ({
    id: 1,
    context: 'c',
    state: 'success',
    description: null,
    avatar_url: `https://avatars.githubusercontent.com/in/${id}?v=4`,
    creator: { login },
  });

  it("takes only the Actions bot's when the rule names no other app", () => {
    expect(fromSource(undefined)(status('github-actions[bot]', 15368))).toBe(true);
    expect(fromSource(undefined)(status('ci[bot]', APP))).toBe(false);
  });

  it("takes only the named app's, by the app id in the avatar", () => {
    expect(fromSource(APP)(status('ci[bot]', APP))).toBe(true);
    expect(fromSource(APP)(status('github-actions[bot]', 15368))).toBe(false);
    expect(fromSource(APP)(status('other[bot]', 4242420))).toBe(false);
    const { avatar_url, ...bare } = status('ci[bot]', APP);
    expect(fromSource(APP)({ ...bare, creator: { avatar_url } })).toBe(true);
    expect(fromSource(APP)(bare)).toBe(false);
    expect(fromSource(APP)({ ...bare, avatar_url: `https://avatars.githubusercontent.com/in/${APP}` })).toBe(true);
    expect(fromSource(APP)({ ...bare, creator: null })).toBe(false);
    expect(fromSource(undefined)({ ...bare, creator: null })).toBe(false);
  });
});

describe('post-status', () => {
  const env = {
    REPO: 'o/r',
    SHA: 'abc',
    CONTEXT: 'Visual changes',
    STATE: 'success',
    DESCRIPTION: 'd',
    TARGET_URL: 'u',
  };
  const posted = (listed: unknown[], extra: Record<string, string>) => {
    const fake = api(listed);
    const lines: string[] = [];
    main({ ...env, ...extra }, fake.call, (line: string) => lines.push(line));
    return { post: fake.posts[0], lines };
  };

  it("posts with the app's token when the rule names that app", () => {
    const { post, lines } = posted(rules(APP), { APP_TOKEN: 't' });
    expect(post).toEqual([
      'repos/o/r/statuses/abc',
      { state: 'success', context: 'Visual changes', description: 'd', target_url: 'u' },
      { token: 't' },
    ]);
    expect(lines).toEqual([]);
  });

  it('posts with the Actions token while the rule names Actions, even with an app token', () => {
    expect(posted(rules(15368), { APP_TOKEN: 't' }).post?.[2]).toEqual({});
  });

  it('warns when the rule names an app and there is no token for it', () => {
    const { post, lines } = posted(rules(APP), {});
    expect(post?.[2]).toEqual({});
    expect(lines.join()).toMatch(/::warning::.*424242/);
  });

  it('posts with the Actions token when the rules cannot be read', () => {
    const posts: unknown[] = [];
    const lines: string[] = [];
    const call: Api = (method, _route, _body, options) => {
      if (method !== 'POST') throw new Error('HTTP 502');
      posts.push(options);
      return {};
    };
    main({ ...env, APP_TOKEN: 't' }, call, (line: string) => lines.push(line));
    expect(posts).toEqual([{}]);
    expect(lines.join()).toMatch(/::warning::.*502/);
  });

  it("falls back to the Actions token when the app's is refused, and only then", () => {
    const tried: unknown[] = [];
    const refusing: Api = (method, _route, _body, options) => {
      if (method !== 'POST') return rules(APP);
      tried.push(options);
      if (options?.token) throw new Error('HTTP 403');
      return {};
    };
    main({ ...env, APP_TOKEN: 't' }, refusing, () => {});
    expect(tried).toEqual([{ token: 't' }, {}]);
    const lines: string[] = [];
    main({ ...env, APP_TOKEN: 't' }, refusing, (line: string) => lines.push(line));
    expect(lines.join()).toMatch(/::warning::.*403/);
    let posts = 0;
    const broken: Api = (method) => {
      if (method !== 'POST') return rules(APP);
      posts += 1;
      throw new Error('HTTP 500');
    };
    expect(() => main(env, broken, () => {})).toThrow(/500/);
    expect(posts).toBe(1);
  });

  it('takes the app when any rule names one for the status', () => {
    const listed = [...rules(15368), ...rules(APP)];
    expect(requiredApp(api(listed).call, 'o/r', 'main', 'Visual changes')).toBe(APP);
  });

  it.each(['REPO', 'SHA', 'CONTEXT', 'STATE'])('needs %s', (name) => {
    expect(() => main({ ...env, [name]: '' }, api([]).call)).toThrow(/needs REPO/);
  });

  it('reads the rule of main unless BRANCH names another, and runs as a script', async () => {
    const routes: string[] = [];
    const call: Api = (method, route) => {
      if (method === 'GET') routes.push(route);
      return [];
    };
    main({ ...env, BRANCH: 'trunk' }, call);
    expect(routes[0]).toMatch(/^repos\/o\/r\/rules\/branches\/trunk\?/);
    await expect(runAsScript(fileURLToPath(new URL('./post-status.ts', import.meta.url)), [], {})).rejects.toThrow(
      /needs REPO/,
    );
  });
});
