// The start of each Agent SDK run (autofix/sdk.ts, review/sdk.ts). It gives the fetch and SDK to
// call, the app's checkout and required variables.

import { appRoot } from './app.ts';
import type { Fetch } from '../review/github.ts';

/** `deps` with each missing part filled from the runtime, and `need(name)` for a variable that must be set. */
export async function sdkRun(
  env: Record<string, string | undefined>,
  deps: { sdk?: typeof import('@anthropic-ai/claude-agent-sdk'); fetchImpl?: Fetch; root?: string },
) {
  const fetchImpl = deps.fetchImpl ?? (fetch as unknown as Fetch);
  const sdk = deps.sdk ?? (await import('@anthropic-ai/claude-agent-sdk'));
  const root = deps.root ?? appRoot();
  const need = (name: string) => {
    const value = env[name];
    if (!value) throw new Error(`${name} is not set`);
    return value;
  };
  return { fetchImpl, sdk, root, need };
}
