// @vitest-environment node
// layout-check.ts, the file the apps keep: its hooks with a fake Playwright test and page, and a
// stand-in visual-run.ts.
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { layoutAfterEach, layoutChecks, type LayoutTest } from './layout-check.ts';

type Hook = (fixtures: { page: never }, info?: never) => Promise<void>;

/** A ci checkout whose visual-run.ts records what it is asked and answers `answer`. */
const checkout = (answer: string | null) => {
  const ci = mkdtempSync(path.join(tmpdir(), 'lc-'));
  mkdirSync(path.join(ci, 'visual-review/layout-lint'), { recursive: true });
  writeFileSync(
    path.join(ci, 'visual-review/layout-lint/visual-run.ts'),
    `export const calls = [];
export async function lintVisualState(page, title, out, received) {
  calls.push({ page, title, out, pictures: [await received('https://tiles.example/1.png'), await received('https://tiles.example/2.png'), await received('https://tiles.example/3.png')] });
  return ${JSON.stringify(answer)};
}`,
  );
  return ci;
};

/** A Playwright-like test that keeps its hooks, and a page that fires `response` to its listeners. */
const harness = (width = 402) => {
  const before: Hook[] = [];
  const after: Hook[] = [];
  const test: LayoutTest = {
    beforeEach: (h) => before.push(h as never),
    afterEach: (h) => after.push(h as never),
  };
  const listeners: ((r: unknown) => void)[] = [];
  const page = {
    on: (_: string, f: (r: unknown) => void) => listeners.push(f),
    viewportSize: () => ({ width, height: 874 }),
  };
  const respond = (
    url: string,
    type: string,
    ok = true,
    headers: Record<string, string> = { 'content-type': 'image/png' },
    gone = false,
  ) =>
    listeners.forEach((f) =>
      f({
        url: () => url,
        ok: () => ok,
        request: () => ({ resourceType: () => type }),
        headers: () => headers,
        body: async () => (gone ? Promise.reject(new Error('gone')) : Buffer.from(url)),
      }),
    );
  const info = (over: Record<string, unknown> = {}) => {
    const set: number[] = [];
    return {
      set,
      value: {
        status: 'passed',
        expectedStatus: 'passed',
        titlePath: ['visual.spec.ts', 'the map', 'sheet half'],
        project: { name: 'visual-phone-webkit' },
        timeout: 30_000,
        setTimeout: (ms: number) => set.push(ms),
        outputPath: (...parts: string[]) => path.join('/out', ...parts),
        ...over,
      },
    };
  };
  return { test, before, after, page, respond, info, listening: () => listeners.length };
};

const callsOf = async (ci: string) =>
  (
    (await import(path.join(ci, 'visual-review/layout-lint/visual-run.ts'))) as {
      calls: Record<string, unknown>[];
    }
  ).calls;

describe('layoutAfterEach', () => {
  it.each([402, 1470])('lints a screen %ipx wide (which rules a width gets is visual-run’s)', async (width) => {
    const ci = checkout(null);
    const { test, after, page, info } = harness(width);
    layoutAfterEach(test, ci);
    await after[0]({ page: page as never }, info().value as never);
    expect(await callsOf(ci)).toHaveLength(1);
  });

  it('does nothing where no ci checkout is named', async () => {
    const h = harness();
    layoutAfterEach(h.test, undefined);
    await h.before[0]({ page: h.page as never });
    expect(h.listening()).toBe(0);
    const i = h.info();
    await h.after[0]({ page: h.page as never }, i.value as never);
    expect(i.set).toEqual([]);
  });

  it('lints a page it never watched, with no pictures to hand over', async () => {
    const ci = checkout(null);
    const h = harness();
    layoutAfterEach(h.test, ci);
    await h.after[0]({ page: h.page as never }, h.info().value as never);
    const [call] = await callsOf(ci);
    expect(call.pictures).toEqual([undefined, undefined, undefined]);
  });

  it("hands over an empty picture when the page can no longer read a response's bytes", async () => {
    const ci = checkout(null);
    const h = harness();
    layoutAfterEach(h.test, ci);
    await h.before[0]({ page: h.page as never });
    h.respond('https://tiles.example/1.png', 'image', true, { 'content-type': 'image/png' }, true);
    await h.after[0]({ page: h.page as never }, h.info().value as never);
    const [call] = await callsOf(ci);
    expect((call.pictures as { body: Buffer }[])[0].body).toEqual(Buffer.alloc(0));
  });

  it("adds its two minutes on top of another hook's time, and records them for the next", async () => {
    const ci = checkout(null);
    const h = harness();
    layoutAfterEach(h.test, ci);
    await h.before[0]({ page: h.page as never });
    const i = h.info({ hookTime: 90_000 });
    await h.after[0]({ page: h.page as never }, i.value as never);
    expect(i.set).toEqual([240_000]);
    expect((i.value as { hookTime?: number }).hookTime).toBe(210_000);
  });

  it("lints the test's page under its project and title, with two more minutes, and passes a clean screen", async () => {
    const ci = checkout(null);
    const h = harness();
    layoutAfterEach(h.test, ci);
    await h.before[0]({ page: h.page as never });
    const i = h.info();
    await h.after[0]({ page: h.page as never }, i.value as never);
    expect(i.set).toEqual([150_000]);
    const [call] = await callsOf(ci);
    expect(call).toMatchObject({
      page: h.page,
      title: 'visual-phone-webkit the map sheet half',
      out: '/out/layout-lint',
    });
  });

  it('hands the lint the pictures the page received, and none it did not, or that failed', async () => {
    const ci = checkout(null);
    const h = harness();
    layoutAfterEach(h.test, ci);
    await h.before[0]({ page: h.page as never });
    h.respond('https://tiles.example/1.png', 'image', true, { 'content-type': 'image/webp' });
    h.respond('https://tiles.example/2.png', 'image', false);
    h.respond('https://tiles.example/3.png', 'script');
    await h.after[0]({ page: h.page as never }, h.info().value as never);
    const [call] = await callsOf(ci);
    expect(call.pictures).toEqual([
      { body: Buffer.from('https://tiles.example/1.png'), type: 'image/webp' },
      undefined,
      undefined,
    ]);
  });

  it("takes a picture's type as png when the response names none", async () => {
    const ci = checkout(null);
    const h = harness();
    layoutAfterEach(h.test, ci);
    await h.before[0]({ page: h.page as never });
    h.respond('https://tiles.example/1.png', 'image', true, {});
    await h.after[0]({ page: h.page as never }, h.info().value as never);
    const [call] = await callsOf(ci);
    expect((call.pictures as { type: string }[])[0].type).toBe('image/png');
  });

  it("fails the test with the lint's findings", async () => {
    const ci = checkout('✗ tap-area: "Save" is too small to tap easily');
    const h = harness();
    layoutAfterEach(h.test, ci);
    await h.before[0]({ page: h.page as never });
    await expect(h.after[0]({ page: h.page as never }, h.info().value as never)).rejects.toThrow('✗ tap-area');
  });

  it('leaves a test that already failed to its own failure', async () => {
    const ci = checkout('✗ tap-area');
    const h = harness();
    layoutAfterEach(h.test, ci);
    await h.before[0]({ page: h.page as never });
    const i = h.info({ status: 'failed' });
    await h.after[0]({ page: h.page as never }, i.value as never);
    expect(i.set).toEqual([]);
    expect(await callsOf(ci)).toEqual([]);
  });
});

describe('layoutChecks, on the generated shots', () => {
  it('is none without a ci checkout, or where the app’s generated shots are not linted', () => {
    expect(layoutChecks('/out', undefined)).toEqual([]);
    expect(layoutChecks('/out', '/ci', 'false')).toEqual([]);
    expect(layoutChecks('/out', '/ci', 'true')).toHaveLength(1);
    expect(layoutChecks('/out', '/ci', undefined)).toHaveLength(1);
  });

  it('lints the shot’s page under its name, with the pictures that loaded', async () => {
    const ci = checkout('✗ tap-area');
    const h = harness();
    const [check] = layoutChecks('/out', ci);
    expect(check.atEnd).toBe(true);
    check.watch(h.page as never);
    h.respond('https://tiles.example/1.png', 'image');
    h.respond('https://tiles.example/2.png', 'image', true, {}, true);
    h.respond('https://tiles.example/3.png', 'script');
    expect(await check.find(h.page as never, 'route-home-dark')).toBe('✗ tap-area');
    const [call] = await callsOf(ci);
    expect(call).toMatchObject({ title: 'route-home-dark', out: path.join('/out', 'route-home-dark') });
    expect(call.pictures).toEqual([
      { body: Buffer.from('https://tiles.example/1.png'), type: 'image/png' },
      undefined,
      undefined,
    ]);
  });

  it('keeps nothing of a clean screen', async () => {
    const out = mkdtempSync(path.join(tmpdir(), 'lc-out-'));
    mkdirSync(path.join(out, 'route-home-dark'));
    const [check] = layoutChecks(out, checkout(null));
    expect(await check.find(harness().page as never, 'route-home-dark')).toBe('');
    expect(existsSync(path.join(out, 'route-home-dark'))).toBe(false);
  });
});
