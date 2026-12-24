// launchKillable against a real WebKit that leaves a process behind, holding its output, as CI's
// does now and then. Skipped where there is no WebKit, never on CI, which installs it.
import { chmodSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit } from 'playwright';
import { describe, expect, it } from 'vitest';
import { launchKillable } from './webkit.ts';

const runs = Boolean(process.env.CI) || existsSync(webkit.executablePath());

describe.skipIf(!runs || process.platform !== 'linux')('launchKillable', () => {
  it('closes a WebKit that leaves a process holding its output', async () => {
    const wrapper = path.join(tmpdir(), 'leaves-one-behind.sh');
    // tail never ends, and holds the output Playwright waits on
    writeFileSync(wrapper, `#!/bin/sh\ntail -f /dev/null &\nexec "${webkit.executablePath()}" "$@"\n`);
    chmodSync(wrapper, 0o755);
    const browser = await launchKillable(webkit, { executablePath: wrapper });
    const page = await browser.newPage();
    await page.setContent('<p>hi</p>');
    expect(await page.textContent('p')).toBe('hi');
    await browser.close();
    expect(browser.isConnected()).toBe(false);
  });
});
