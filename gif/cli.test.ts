import { existsSync, mkdirSync, mkdtempSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { MockInstance } from 'vitest';

// Everything with a side effect is a stand-in: no builds, no browser, no
// ffmpeg, no git. What's left is the order cli.ts does things in, and what
// it hands each part.
const calls = vi.hoisted(() => [] as string[]);
const fakes = vi.hoisted(() => ({
  playwright: undefined as unknown,
}));

vi.mock('./build.ts', () => ({
  addBaseTree: vi.fn((_root: string, ref: string) => calls.push(`base ${ref}`)),
  build: vi.fn(({ mode }: { cwd: string; mode?: string }) => calls.push(`build ${mode}`)),
  git: vi.fn((_root: string, ...args: string[]) => {
    calls.push(`git ${args.join(' ')}`);
    if (args[0] === 'remote') return 'https://github.com/jbhirsh/BoardGames.git';
    if (args[0] === 'rev-parse') return 'abc1234';
    return '';
  }),
  serve: vi.fn(() => {
    calls.push('serve');
    return Promise.resolve(`http://127.0.0.1:${4000 + calls.length}`);
  }),
  stopServers: vi.fn(() => Promise.resolve()),
}));
vi.mock('./ffmpeg.ts', async () => {
  const fs = await import('node:fs');
  const nodePath = await import('node:path');
  const write = (out: string) => {
    fs.mkdirSync(nodePath.dirname(out), { recursive: true });
    fs.writeFileSync(out, 'GIF89a');
  };
  return {
    checkFfmpeg: vi.fn((labels: boolean) => calls.push(`ffmpeg ${labels}`)),
    framesToGif: vi.fn((dir: string, out: string, { width }: { width: number }) => {
      calls.push(`gif ${nodePath.basename(dir)} ${nodePath.basename(out)} ${width}`);
      write(out);
    }),
    sideBySide: vi.fn((_b: string, _a: string, out: string, { width }: { width: number }) => {
      calls.push(`side ${nodePath.basename(out)} ${width}`);
      write(out);
    }),
  };
});
vi.mock('./record.ts', () => ({
  showPointer: vi.fn(() => Promise.resolve(calls.push('pointer'))),
  waitForPictures: vi.fn(() => Promise.resolve(calls.push('pictures'))),
  recordFrames: vi.fn((_page: unknown, clip: unknown) => {
    calls.push(`record ${JSON.stringify(clip)}`);
    return Promise.resolve(() => {
      calls.push('stop');
      return Promise.resolve({ sent: 10, stills: 5, seconds: 1, rests: [] });
    });
  }),
}));
vi.mock('./publish.ts', async (actual) => ({
  ...(await actual()),
  publishFiles: vi.fn(
    (
      _git: unknown,
      files: [string, string][],
      options: { message: string; branch: string; push: boolean },
    ) => {
      calls.push(
        `publish ${files.map(([file]) => file).join(',')} ${options.branch} ${options.push}`,
      );
      return 'f00d';
    },
  ),
}));
vi.mock('./route.ts', async (actual) => ({
  ...(await actual()),
  routePage: vi.fn((_context: unknown, dir: string) =>
    Promise.resolve(calls.push(`route ${path.basename(dir)}`)),
  ),
}));
vi.mock('./videos.ts', () => ({
  main: vi.fn((argv: string[]) => Promise.resolve(calls.push(`videos ${argv.join(' ')}`))),
}));
vi.mock('../lib/app.ts', async (actual) => ({
  ...(await actual()),
  importFromApp: vi.fn((name: string) => Promise.reject(new Error(`no ${name}`))),
  appPlaywright: vi.fn(() => Promise.resolve(fakes.playwright)),
}));

const { main } = await import('./cli.ts');
const publish = await import('./publish.ts');
const buildModule = await import('./build.ts');
const ffmpeg = await import('./ffmpeg.ts');
const record = await import('./record.ts');
const videos = await import('./videos.ts');

/** The run's work directory, from where the frames went. */
const workDir = () => path.dirname(vi.mocked(ffmpeg.framesToGif).mock.calls[0][0]);

/** What console.log printed, a line each. */
const printed = () => log.mock.calls.map(([line]) => String(line));

/**
 * A browser whose pages note what's done with them.
 */
function fakeBrowser(viewport: { width: number; height: number } = { width: 402, height: 874 }) {
  const page = {
    goto: vi.fn((url: string) => Promise.resolve(calls.push(`goto ${url}`))),
    viewportSize: () => viewport,
  };
  const context = {
    newPage: vi.fn(() => Promise.resolve(page)),
    close: vi.fn(() => Promise.resolve(calls.push('context closed'))),
  };
  const browser = {
    newContext: vi.fn((options: object) => {
      calls.push(`context ${JSON.stringify(options)}`);
      return Promise.resolve(context);
    }),
    close: vi.fn(() => Promise.resolve(calls.push('browser closed'))),
  };
  const launch = vi.fn((options: object) => {
    calls.push(`launch ${JSON.stringify(options)}`);
    return Promise.resolve(browser);
  });
  return { browser, launch, page };
}

const SCENARIO = `
export default {
  name: 'flow',
  path: '/start',
  async setup(_page, gif) { globalThis.gifCalls.push('scenario setup ' + gif.side); },
  async ready(_page, gif) { globalThis.gifCalls.push('scenario ready ' + typeof gif.glide); },
  async play(_page, gif) { globalThis.gifCalls.push('play ' + gif.side + ' ' + gif.origin.slice(0, 16)); },
};
`;
const SETUP = `
export default {
  options: { fixtures: { type: 'boolean' } },
  async beforeSetup(_page, ctx) { globalThis.gifCalls.push('before setup ' + ctx.side + ' ' + ctx.options.fixtures); },
  async afterSetup(_page, ctx) { globalThis.gifCalls.push('after setup ' + ctx.side); },
  async check(_page, ctx) { globalThis.gifCalls.push('check ' + ctx.side); },
};
`;

/**
 * An app with a scenario, a setup module and the gif settings given.
 */
function app(gif: Record<string, unknown>, files: Record<string, string> = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'gif-cli-'));
  mkdirSync(path.join(root, '.github'));
  writeFileSync(path.join(root, '.github', 'ci.json'), JSON.stringify({ gif }));
  writeFileSync(path.join(root, 'package.json'), '{"type": "module"}');
  for (const [file, text] of Object.entries({
    'flow.mjs': SCENARIO,
    'setup.mjs': SETUP,
    ...files,
  })) {
    writeFileSync(path.join(root, file), text);
  }
  process.env.APP_ROOT = root;
  return root;
}

let log: MockInstance;
beforeEach(() => {
  calls.length = 0;
  Object.assign(globalThis, { gifCalls: calls });
  log = vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  delete process.env.APP_ROOT;
  vi.restoreAllMocks();
});

describe('main, for a web app', () => {
  it('builds both, records the scenario against each around the setup module, and publishes', async () => {
    const { launch } = fakeBrowser();
    fakes.playwright = { webkit: { launch } };
    const root = app({ setup: 'setup.mjs', build: { mode: 'test' }, cellWidth: 420 });
    await main(['flow.mjs', '--dir', '263', '--fixtures']);
    const side = (name: string) => [
      expect.stringMatching(
        /^context \{"viewport":\{"width":402,"height":874\},"deviceScaleFactor":1,"colorScheme":"light","reducedMotion":"no-preference","serviceWorkers":"block"\}$/,
      ),
      'pointer',
      `before setup ${name} true`,
      `scenario setup ${name}`,
      `after setup ${name}`,
      expect.stringMatching(/^goto http:\/\/127\.0\.0\.1:\d+\/start$/),
      'scenario ready function',
      'pictures',
      `check ${name}`,
      'record {"x":0,"y":0,"width":402,"height":874}',
      expect.stringMatching(new RegExp(`^play ${name} http://127.0.0.1`)),
      'stop',
      `check ${name}`,
      'context closed',
    ];
    expect(calls).toEqual([
      'ffmpeg false',
      'git remote get-url origin',
      'base origin/main',
      'build test',
      'build test',
      'launch {"handleSIGINT":false,"handleSIGTERM":false}',
      'serve',
      ...side('before'),
      'serve',
      ...side('after'),
      'gif frames-before flow-before.gif 402',
      'gif frames-after flow-after.gif 402',
      'git rev-parse --short HEAD',
      'publish 263/flow-before.gif,263/flow-after.gif screenshots true',
      'browser closed',
      expect.stringMatching(/^git worktree remove --force .*base$/),
    ]);
    const printed = log.mock.calls.map(([line]) => String(line)).join('\n');
    expect(printed).toContain(
      `pr-gif: ${path.join(root, 'pr-gif', 'flow', 'flow-before.gif')} is 0 KB`,
    );
    expect(printed).toContain(
      publish.markdownTable(
        'jbhirsh/BoardGames',
        'f00d',
        [
          {
            name: 'flow',
            before: '263/flow-before.gif',
            after: '263/flow-after.gif',
            sideBySide: null,
          },
        ],
        { width: 420, base: 'main' },
      ),
    );
    const [, , options] = vi.mocked(publish.publishFiles).mock.calls[0] as [
      unknown,
      unknown,
      { message: string },
    ];
    expect(options.message).toMatch(
      /^Add the flow GIFs for 263\n\nRecorded from local builds of origin\/main and abc1234/,
    );
  });

  it('records only "after" for new UI, writing locally without --dir', async () => {
    const { launch } = fakeBrowser();
    fakes.playwright = { webkit: { launch } };
    app({});
    await main(['flow.mjs', '--after-only', '--width', '300', '--keep']);
    expect(calls).not.toContain('base origin/main');
    expect(calls.filter((c) => c.startsWith('build'))).toEqual(['build undefined']);
    expect(calls).toContain('gif frames-after flow-after.gif 300');
    expect(calls.some((c) => c.startsWith('publish'))).toBe(false);
    expect(calls.some((c) => c.startsWith('git remote'))).toBe(false);
    expect(log.mock.calls.map(([line]) => String(line))).toContainEqual(
      expect.stringMatching(/^pr-gif: kept /),
    );
  });

  it('goes on with "after" alone when "before" fails and may, and only then', async () => {
    const { launch } = fakeBrowser();
    fakes.playwright = { webkit: { launch } };
    app({});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const build = await import('./build.ts');
    vi.mocked(build.build).mockImplementationOnce(() => {
      throw new Error('main has no such screen');
    });
    await main(['flow.mjs', '--before-may-fail']);
    expect(calls).toContain('gif frames-after flow-after.gif 402');
    expect(calls.some((c) => c.includes('flow-before.gif'))).toBe(false);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"before" failed (main has no such'));

    // Played, not built: the scenario stops on main's app.
    calls.length = 0;
    const record = await import('./record.ts');
    vi.mocked(record.recordFrames).mockImplementationOnce(() =>
      Promise.reject(new Error('no button')),
    );
    await main(['flow.mjs', '--before-may-fail']);
    expect(calls.filter((c) => c.startsWith('gif '))).toEqual([
      'gif frames-after flow-after.gif 402',
    ]);

    calls.length = 0;
    vi.mocked(record.recordFrames).mockImplementationOnce(() =>
      Promise.reject(new Error('no button')),
    );
    await expect(main(['flow.mjs'])).rejects.toThrow('no button');
  });

  it("joins the two side by side, at twice the window's width, a scenario's own window and clip", async () => {
    const { launch } = fakeBrowser({ width: 1100, height: 640 });
    fakes.playwright = { webkit: { launch } };
    app(
      { scale: 2 },
      {
        'wide.mjs': `export default {
          viewport: { width: 1100, height: 640 },
          colorScheme: 'dark',
          clip: async (page) => ({ x: 0, y: 80, width: page.viewportSize().width, height: 100 }),
          async play() {},
        };`,
      },
    );
    await main(['wide.mjs', '--side-by-side', '--dir', '9', '--no-push']);
    expect(calls).toContain('ffmpeg true');
    expect(calls).toContain('side wide-side-by-side.gif 1000');
    expect(calls).toContain('record {"x":0,"y":80,"width":1100,"height":100}');
    expect(calls.find((c) => c.startsWith('context {'))).toContain(
      '"deviceScaleFactor":2,"colorScheme":"dark"',
    );
    expect(calls).toContain('publish 9/wide-side-by-side.gif screenshots false');
  });

  it('serves each build, records at its fps, says what it did, and leaves nothing behind', async () => {
    const { launch } = fakeBrowser();
    fakes.playwright = { webkit: { launch } };
    const root = app({ host: 'localhost' });
    vi.mocked(buildModule.serve).mockClear();
    vi.mocked(buildModule.stopServers).mockClear();
    vi.mocked(record.recordFrames).mockClear();
    vi.mocked(ffmpeg.framesToGif).mockClear();
    const signals = [process.listenerCount('SIGINT'), process.listenerCount('SIGTERM')];
    await main(['flow.mjs', '--fps', '7']);
    const work = workDir();
    expect(vi.mocked(buildModule.serve).mock.calls).toEqual([
      [{ root, outDir: path.join(work, 'dist-before'), host: 'localhost', servers: [] }],
      [{ root, outDir: path.join(work, 'dist-after'), host: 'localhost', servers: [] }],
    ]);
    expect(vi.mocked(record.recordFrames).mock.calls.map((call) => call[3])).toEqual([
      { fps: 7 },
      { fps: 7 },
    ]);
    // Each side's server is stopped once it's recorded, and again at the end,
    // from the list serve put it in.
    expect(vi.mocked(buildModule.stopServers)).toHaveBeenCalledTimes(3);
    const [[{ servers }]] = vi.mocked(buildModule.serve).mock.calls;
    for (const call of [
      ...vi.mocked(buildModule.serve).mock.calls.map(([options]) => options.servers),
      ...vi.mocked(buildModule.stopServers).mock.calls.map(([list]) => list),
    ]) {
      expect(call).toBe(servers);
    }
    expect(printed()).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^pr-gif: recording before at http:\/\/127\.0\.0\.1:\d+$/),
        'pr-gif: before: 10 frames painted over 1.0 s, 5 kept',
        expect.stringMatching(/^pr-gif: recording after at http:\/\/127\.0\.0\.1:\d+$/),
        'pr-gif: after: 10 frames painted over 1.0 s, 5 kept',
        'pr-gif: look through them before publishing.',
      ]),
    );
    expect(printed().some((line) => line.startsWith('pr-gif: kept'))).toBe(false);
    expect(existsSync(work)).toBe(false);
    expect([process.listenerCount('SIGINT'), process.listenerCount('SIGTERM')]).toEqual(signals);
  });

  it('keeps the work directory with --keep, and publishes "after" alone as from HEAD', async () => {
    const { launch } = fakeBrowser();
    fakes.playwright = { webkit: { launch } };
    app({ cellWidth: 420 });
    vi.mocked(ffmpeg.framesToGif).mockClear();
    await main(['flow.mjs', '--after-only', '--dir', '263', '--keep']);
    const work = workDir();
    expect(existsSync(work)).toBe(true);
    expect(printed()).toContain(`pr-gif: kept ${work}`);
    // No base, so no worktree to remove.
    expect(calls.filter((c) => c.startsWith('git worktree'))).toEqual([]);
    const [, , options] = vi.mocked(publish.publishFiles).mock.calls.at(-1) as [
      unknown,
      unknown,
      { message: string },
    ];
    expect(options.message).toMatch(/\n\nRecorded from local builds of abc1234 \(with any/);
    expect(printed().join('\n')).toContain(
      publish.markdownTable(
        'jbhirsh/BoardGames',
        'f00d',
        [{ name: 'flow', before: null, after: '263/flow-after.gif', sideBySide: null }],
        { width: 420, base: 'main' },
      ),
    );
  });

  it("names the base in the table without its remote's name, and only a remote's", async () => {
    const { launch } = fakeBrowser();
    fakes.playwright = { webkit: { launch } };
    app({ cellWidth: 420 });
    const table = (base: string) =>
      publish.markdownTable(
        'jbhirsh/BoardGames',
        'f00d',
        [
          {
            name: 'flow',
            before: '9/flow-before.gif',
            after: '9/flow-after.gif',
            sideBySide: null,
          },
        ],
        { width: 420, base },
      );
    await main(['flow.mjs', '--dir', '9', '--base', 'upstream/main']);
    expect(printed().join('\n')).toContain(table('main'));
    log.mockClear();
    await main(['flow.mjs', '--dir', '9', '--base', 'backup/origin/main']);
    expect(calls).toContain('base backup/origin/main');
    expect(printed().join('\n')).toContain(table('backup/origin/main'));
  });

  it('warns of a GIF over 5 MB, rather than only saying its size', async () => {
    const { launch } = fakeBrowser();
    fakes.playwright = { webkit: { launch } };
    const root = app({});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(ffmpeg.framesToGif).mockImplementationOnce((_dir, out) => {
      mkdirSync(path.dirname(out), { recursive: true });
      writeFileSync(out, '');
      // Sparse: 6 MB to stat, nothing on disk.
      truncateSync(out, 6 * 1024 * 1024);
    });
    await main(['flow.mjs']);
    const big = path.join(root, 'pr-gif', 'flow', 'flow-before.gif');
    expect(warn.mock.calls).toEqual([[expect.stringMatching(/ is 6\.0 MB, over 5 MB, /)]]);
    expect(warn.mock.calls[0][0]).toContain(big);
    expect(printed().some((line) => line.includes(big))).toBe(false);
    expect(printed()).toContain(
      `pr-gif: ${path.join(root, 'pr-gif', 'flow', 'flow-after.gif')} is 0 KB`,
    );
  });

  it('fails when "after" fails, even with --before-may-fail', async () => {
    const { launch } = fakeBrowser();
    fakes.playwright = { webkit: { launch } };
    app({});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(buildModule.build)
      .mockImplementationOnce(() => calls.push('build before'))
      .mockImplementationOnce(() => {
        throw new Error('the change broke the build');
      });
    await expect(main(['flow.mjs', '--before-may-fail'])).rejects.toThrow(
      'the change broke the build',
    );
    expect(warn).not.toHaveBeenCalled();
  });

  it('refuses a scenario or setup module of the wrong shape, before building anything', async () => {
    app(
      { setup: 'setup.mjs' },
      {
        'old.mjs': 'export default { async run() {} };',
        'bad.mjs': 'export default { before() {} };',
      },
    );
    await expect(main(['old.mjs'])).rejects.toThrow(
      'pr-gif: old.mjs: unknown key "run"; play(page, gif) is missing',
    );
    app({ setup: 'bad.mjs' }, { 'bad.mjs': 'export default { before() {} };' });
    await expect(main(['flow.mjs'])).rejects.toThrow('pr-gif: bad.mjs: unknown key "before"');
    expect(calls.some((c) => c.startsWith('build'))).toBe(false);
  });

  it('cleans up after a failure, and passes it on, saying how to install WebKit', async () => {
    const launch = vi.fn(() => Promise.reject(new Error('no browser')));
    fakes.playwright = { webkit: { launch } };
    app({});
    await expect(main(['flow.mjs'])).rejects.toMatchObject({
      message: expect.stringContaining('npx playwright install --with-deps webkit'),
      cause: new Error('no browser'),
    });
    expect(calls.at(-1)).toMatch(/^git worktree remove --force /);
  });
});

describe('main, interrupted', () => {
  // Ctrl-C or a runner's SIGTERM while a side plays: the handler main gave
  // process.once, called as Node would, then the page closed under the
  // scenario, as it is once the browser goes.
  const STOPPED = `
export default {
  async play(_page, gif) { globalThis.gifInterrupt(gif.side); throw new Error('page closed'); },
};
`;

  it('cleans up once, swallows what breaks on the way out, and exits 130 or 143', async () => {
    const { launch } = fakeBrowser();
    fakes.playwright = { webkit: { launch } };
    app({}, { 'stopped.mjs': STOPPED });
    const once = vi.spyOn(process, 'once');
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const handler = (signal: string) =>
      once.mock.calls.findLast(([name]) => name === signal)?.[1] as (s: string) => void;
    onTestFinished(() => {
      delete (globalThis as { gifInterrupt?: unknown }).gifInterrupt;
    });
    for (const [signal, code] of [
      ['SIGINT', 130],
      ['SIGTERM', 143],
    ] as const) {
      calls.length = 0;
      exit.mockClear();
      Object.assign(globalThis, {
        gifInterrupt: (side: string) => {
          calls.push(`interrupted ${side}`);
          handler(signal)(signal);
        },
      });
      // --before-may-fail goes on to "after" only when "before" failed on its own.
      await main(['stopped.mjs', '--before-may-fail']);
      expect(exit.mock.calls).toEqual([[code]]);
      expect(calls.filter((c) => c.startsWith('interrupted'))).toEqual(['interrupted before']);
      expect(calls.filter((c) => c === 'browser closed')).toHaveLength(1);
      expect(calls.filter((c) => c.startsWith('git worktree remove'))).toHaveLength(1);
      expect(calls.some((c) => c.startsWith('gif '))).toBe(false);
      expect(warn).not.toHaveBeenCalled();
      expect(process.listeners('SIGINT')).not.toContain(handler('SIGINT'));
      expect(process.listeners('SIGTERM')).not.toContain(handler('SIGTERM'));
    }
  });
});

describe('main, for a page the repo builds itself (gif.page)', () => {
  it('builds each side with the page module, and routes its folder in place of a server', async () => {
    const { launch } = fakeBrowser();
    fakes.playwright = { webkit: { launch } };
    const root = app({ page: 'tools/page.mjs' });
    const build = await import('./build.ts');
    vi.mocked(build.build).mockClear();
    await main(['flow.mjs']);
    const built = vi.mocked(build.build).mock.calls.map(([args]) => args);
    expect(built.map(({ page, outDir }) => [page, path.basename(outDir)])).toEqual([
      ['tools/page.mjs', 'dist-before'],
      ['tools/page.mjs', 'dist-after'],
    ]);
    expect(built[1].cwd).toBe(root);
    expect(calls).not.toContain('serve');
    const routed = (side: string) =>
      calls.slice(calls.indexOf(`route dist-${side}`), calls.indexOf(`route dist-${side}`) + 3);
    expect(routed('before')).toEqual(['route dist-before', 'pointer', 'scenario setup before']);
    expect(routed('after')).toEqual(['route dist-after', 'pointer', 'scenario setup after']);
    expect(calls.filter((c) => c.startsWith('goto'))).toEqual([
      'goto http://gif.test/start',
      'goto http://gif.test/start',
    ]);
    expect(calls).toContain('play after http://gif.test');
    expect(calls).toContain('gif frames-before flow-before.gif 402');
    expect(calls).toContain('gif frames-after flow-after.gif 402');
  });

  it('records "after" alone when main has no builder and --before-may-fail says so, and only then', async () => {
    const { launch } = fakeBrowser();
    fakes.playwright = { webkit: { launch } };
    app({ page: 'tools/page.mjs' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const build = await import('./build.ts');
    vi.mocked(build.build).mockImplementationOnce(() => {
      throw new Error('no tools/page.mjs in the base');
    });
    await main(['flow.mjs', '--before-may-fail']);
    expect(calls.filter((c) => c.startsWith('route') || c.startsWith('gif '))).toEqual([
      'route dist-after',
      'gif frames-after flow-after.gif 402',
    ]);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('"before" failed (no tools/page.mjs in the base)'),
    );

    calls.length = 0;
    vi.mocked(build.build).mockImplementationOnce(() => {
      throw new Error('no tools/page.mjs in the base');
    });
    await expect(main(['flow.mjs'])).rejects.toThrow('no tools/page.mjs in the base');
    expect(calls.some((c) => c.startsWith('gif '))).toBe(false);
  });
});

describe('main, for an app whose CI records videos', () => {
  it('hands over to videos.ts, with the app and its settings', async () => {
    const root = app({ source: 'ci-videos' });
    await main(['189', '--side-by-side']);
    expect(calls).toEqual(['videos 189 --side-by-side']);
    expect(vi.mocked(videos.main)).toHaveBeenLastCalledWith(['189', '--side-by-side'], {
      root,
      settings: expect.objectContaining({ source: 'ci-videos' }),
    });
  });
});
