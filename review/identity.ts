// Keeps the GitHub identity token that a Claude pass signs in with fresh
// (ci#360). Claude's federated sign-in exchanges the token in
// ANTHROPIC_IDENTITY_TOKEN_FILE for an API token, and again when that one
// ends. A GitHub identity token lasts 5 minutes (measured, ci#360), and the
// weekly audit's jscpd pass, 13 minutes long, died with `Token exchange
// failed with status 401`: most likely it found only an expired token there.
//
// `signedIn` writes the first token and returns `refresh`, which the pass's
// message loop calls for each message: it rewrites the file, atomically,
// once half of the token's own lifetime has passed. No timer: the loop
// sees a message every few seconds, and half a lifetime leaves a tool call
// of up to two and a half minutes without one. A token that can't be read
// (no `exp`) is left alone, and a refresh that fails keeps the old file and
// says so, since the pass may still finish on the API token it holds.

import { renameSync, writeFileSync } from 'node:fs';

/** When a token was issued and when it ends, in seconds, or null when unreadable. */
export function jwtTimes(jwt: string): { iat: number; exp: number } | null {
  try {
    const { iat, exp } = JSON.parse(
      Buffer.from(jwt.split('.')[1] ?? '', 'base64url').toString('utf8'),
    ) as {
      iat?: unknown;
      exp?: unknown;
    };
    return typeof iat === 'number' && typeof exp === 'number' && exp > iat ? { iat, exp } : null;
  } catch {
    return null;
  }
}

/** The token written to `file`, readable by its owner only, in one step. */
function write(file: string, token: string) {
  const next = `${file}.next`;
  writeFileSync(next, token, { mode: 0o600 });
  renameSync(next, file);
}

/**
 * Writes `mint()`'s token to `file` and returns the call that keeps it fresh.
 *
 * @param file where Claude reads the token
 * @param mint fetches a new identity token (review/sdk.ts's oidcToken)
 * @param now the clock, in seconds
 */
export async function signedIn(
  file: string,
  mint: () => Promise<string>,
  now: () => number = () => Date.now() / 1000,
  warn: (line: string) => void = console.log,
): Promise<() => Promise<void>> {
  let token = await mint();
  write(file, token);
  let warned = false;
  return async () => {
    const times = jwtTimes(token);
    if (!times || now() < times.iat + (times.exp - times.iat) / 2) return;
    try {
      const next = await mint();
      write(file, next);
      token = next;
      warned = false;
    } catch (error) {
      // Once for each run of failures, not for each message.
      if (!warned) {
        const why = error instanceof Error ? error.message : String(error);
        warn(`::warning title=Identity token not refreshed::${why}`);
      }
      warned = true;
    }
  };
}
