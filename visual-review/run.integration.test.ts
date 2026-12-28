import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { stepOutputs } from '../lib/test-script.ts';
import { main } from './run.ts';
import type { Api } from '../lib/comment.ts';
import { HEAD, PR5, PULL, REPO } from './test-run.ts';

afterEach(() => {
  vi.unstubAllEnvs();
});

/** An app checkout whose .github/ci.json has this visual-review key, made APP_ROOT. */
function app(key: Record<string, unknown> = { workflow: 'v.yml', job: 'v', folders: ['f'] }) {
  const root = mkdtempSync(path.join(tmpdir(), 'app-'));
  mkdirSync(path.join(root, '.github'));
  writeFileSync(path.join(root, '.github/ci.json'), JSON.stringify({ 'visual-review': key }));
  vi.stubEnv('APP_ROOT', root);
  return root;
}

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
