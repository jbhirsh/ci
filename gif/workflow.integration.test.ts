import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { main } from './workflow.ts';
import { GIF, folder, saved } from './test-workflow.ts';

/**
 * A Node gh on PATH: `--version`, `pr view` from a file, and `pr edit` turning `--attach` references into links.
 */
function fakeGh(version: string) {
  const bin = folder({});
  const state = path.join(bin, 'body.md');
  writeFileSync(state, 'What changes.');
  const script = path.join(bin, 'gh');
  writeFileSync(
    script,
    `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log(${JSON.stringify(`gh version ${version} (2026-09-01)`)}); process.exit(0); }
if (args[1] === 'view') { console.log(JSON.stringify({ body: fs.readFileSync(${JSON.stringify(state)}, 'utf8'), headRefOid: 'a'.repeat(40) })); process.exit(0); }
let body = fs.readFileSync(args[args.indexOf('--body-file') + 1], 'utf8');
args.forEach((arg, i) => {
if (args[i - 1] === '--attach') body = body.replaceAll('](' + arg + ')', '](https://github.com/user-attachments/assets/id-' + i + ')');
});
fs.writeFileSync(${JSON.stringify(state)}, body);
`,
  );
  chmodSync(script, 0o755);
  process.env.PATH = `${bin}${path.delimiter}${saved.PATH}`;
  return { body: () => readFileSync(state, 'utf8') };
}

describe('main', () => {
  afterEach(() => {
    // An unset variable is deleted again: assigning undefined would set "undefined".
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) Reflect.deleteProperty(process.env, name);
      else process.env[name] = value;
    }
  });

  it("attaches the artifact's GIFs, fetching none of their links, and says so in the summary", () => {
    const gh = fakeGh('2.103.3');
    const cwd = folder({
      'pr-gif/sheet/sheet-after.gif': GIF,
      'pr-gif/sheet/sheet-before.gif': GIF,
    });
    const summary = path.join(cwd, 'summary.md');
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('no network in tests'));
    const logs: string[] = [];
    const env = {
      PR: '12',
      GH_TOKEN: 'token',
      GITHUB_REPOSITORY: 'o/r',
      GITHUB_STEP_SUMMARY: summary,
    };
    try {
      expect(main(['attach'], { env, cwd, log: (l) => logs.push(l) })).toBe(0);
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      fetch.mockRestore();
    }
    expect(gh.body()).toContain('![GIF: sheet before](https://github.com/user-attachments/assets/id-');
    expect(gh.body()).not.toContain('](./');
    expect(logs).toEqual([
      "pr-gif: attached 2 GIFs to #12's description",
      'pr-gif: the description links every attached GIF: https://github.com/o/r/pull/12',
    ]);
    expect(readFileSync(summary, 'utf8')).toBe(
      'Attached the GIFs of `sheet` to [#12](https://github.com/o/r/pull/12).\n',
    );
  });
});
