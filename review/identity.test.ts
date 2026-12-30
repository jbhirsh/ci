import { mkdtempSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { jwtTimes, signedIn } from './identity.ts';

/** An identity token issued at `iat` that ends at `exp`, as GitHub's decode. */
function jwt(iat: number, exp: number, tag = 'a') {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'RS256' })}.${part({ iat, exp, tag })}.sig`;
}

function setup(tokens: string[]) {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'identity-')), 'oidc-token');
  const minted: string[] = [];
  const mint = () => {
    const next = tokens[minted.length];
    if (next === undefined) return Promise.reject(new Error('GitHub is down'));
    minted.push(next);
    return Promise.resolve(next);
  };
  return { file, mint, minted, read: () => readFileSync(file, 'utf8') };
}

describe('jwtTimes', () => {
  it('reads when a token was issued and when it ends', () => {
    expect(jwtTimes(jwt(100, 400))).toEqual({ iat: 100, exp: 400 });
  });

  it.each([
    ['one part', 'abc'],
    ['an empty payload', '.'],
    ['no payload text', 'a..c'],
    ['a payload that is not JSON', 'a.bm90IGpzb24.c'],
    ['no exp', `a.${Buffer.from('{"iat":1}').toString('base64url')}.c`],
    ['text for exp', `a.${Buffer.from('{"iat":1,"exp":"9"}').toString('base64url')}.c`],
    ['an exp not after iat', jwt(400, 400)],
    ['text for iat', `a.${Buffer.from('{"iat":"1","exp":9}').toString('base64url')}.c`],
    ['no iat', `a.${Buffer.from('{"exp":9}').toString('base64url')}.c`],
  ])('is null for %s', (_name, token) => {
    expect(jwtTimes(token)).toBeNull();
  });
});

describe('signedIn', () => {
  it('writes the first token for its owner alone, with no leftover file', async () => {
    const t = setup([jwt(0, 300)]);
    await signedIn(t.file, t.mint, () => 0);
    expect(t.read()).toBe(jwt(0, 300));
    expect(statSync(t.file).mode & 0o777).toBe(0o600);
    expect(readdirSync(path.dirname(t.file))).toEqual(['oidc-token']);
  });

  it('leaves the file alone until half the token has passed, then replaces it', async () => {
    const t = setup([jwt(0, 300, 'first'), jwt(150, 450, 'second')]);
    let now = 0;
    const refresh = await signedIn(t.file, t.mint, () => now);
    now = 149;
    await refresh();
    expect(t.minted).toHaveLength(1);
    now = 150;
    await refresh();
    expect(t.minted).toHaveLength(2);
    expect(t.read()).toBe(jwt(150, 450, 'second'));
    // The new token's own halfway point counts from now on.
    now = 299;
    await refresh();
    expect(t.minted).toHaveLength(2);
    expect(statSync(t.file).mode & 0o777).toBe(0o600);
  });

  it('keeps the old file, and says why, when a refresh fails', async () => {
    const t = setup([jwt(0, 300)]);
    const said: string[] = [];
    let now = 0;
    const refresh = await signedIn(
      t.file,
      t.mint,
      () => now,
      (line) => said.push(line),
    );
    now = 200;
    await refresh();
    expect(t.read()).toBe(jwt(0, 300));
    expect(said).toEqual(['::warning title=Identity token not refreshed::GitHub is down']);
  });

  it('says so once while refreshes keep failing, and again after one works', async () => {
    const tokens = [jwt(0, 300), undefined, undefined, jwt(400, 700), undefined];
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'identity-')), 'oidc-token');
    let calls = 0;
    const said: string[] = [];
    let now = 200;
    const refresh = await signedIn(
      file,
      () => {
        const next = tokens[calls++];
        if (next === undefined) return Promise.reject(new Error('down'));
        return Promise.resolve(next);
      },
      () => now,
      (line) => said.push(line),
    );
    await refresh();
    await refresh();
    expect(said).toHaveLength(1);
    await refresh();
    now = 560;
    await refresh();
    expect(said).toHaveLength(2);
  });

  it('says a refusal that is not an Error as text', async () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'identity-')), 'oidc-token');
    const tokens = [jwt(0, 300)];
    const said: string[] = [];
    const refresh = await signedIn(
      file,
      () =>
        tokens.length
          ? Promise.resolve(tokens.shift() as string)
          : Promise.resolve().then(() => {
              throw 'nope' as unknown;
            }),
      () => 200,
      (line) => said.push(line),
    );
    await refresh();
    expect(said).toEqual(['::warning title=Identity token not refreshed::nope']);
  });

  it('leaves a token it cannot read alone', async () => {
    const t = setup(['jwt']);
    const refresh = await signedIn(t.file, t.mint, () => 1e9);
    await refresh();
    expect(t.minted).toEqual(['jwt']);
    expect(t.read()).toBe('jwt');
  });

  it('with the real clock, takes the new token when the old one is spent', async () => {
    const long = Math.floor(Date.now() / 1000) - 1000;
    const t = setup([jwt(long, long + 300), 'fresh']);
    const refresh = await signedIn(t.file, t.mint);
    await refresh();
    expect(t.read()).toBe('fresh');
  });
});

describe('signedIn, on the real clock', () => {
  it('leaves a token alone until half of its life has passed', async () => {
    const now = Math.floor(Date.now() / 1000);
    const t = setup([jwt(now - 10, now + 290), 'never']);
    const refresh = await signedIn(t.file, t.mint);
    await refresh();
    expect(t.minted).toHaveLength(1);
  });
});
