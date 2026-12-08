import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { existsSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';

// gh, git, unzip, ffprobe, ffmpeg and curl are stand-ins answering from
// `world`; what's checked is what videos.ts asks of them, and makes.
const world = vi.hoisted(() => ({
  asked: [] as string[][],
  api: {} as Record<string, unknown>,
  dispatchError: null as string | null,
  videos: {} as Record<string, string[]>,
  frames: [] as Buffer[],
  decodeCode: 0,
  drawtext: true,
  curl: '200',
  failing: new Set() as Set<string>,
  notFound: {} as Record<string, number>,
  /** the options each command was started with, beside `asked` */
  opts: [] as unknown[],
  /** answers a command itself, ahead of the stand-ins below */
  custom: null as
    | null
    | ((
        cmd: string,
        args: string[],
      ) => { status: number; stdout: string | Buffer; stderr: string } | undefined),
  /** the sleeps it asked for, which return at once */
  sleeps: [] as number[],
  gifBytes: 6,
}));

function answer(
  cmd: string,
  args: string[],
  opts?: unknown,
): { status: number; stdout: string | Buffer; stderr: string } {
  world.asked.push([cmd, ...args]);
  world.opts.push(opts);
  const custom = world.custom?.(cmd, args);
  if (custom) return custom;
  const ok = (stdout: string | Buffer, stderr = '') => ({
    status: 0,
    stdout,
    stderr,
  });
  if (cmd === 'git') return ok('https://github.com/jbhirsh/sift.git\n');
  if (cmd === 'gh') {
    const endpoint = args.find((a) => a.startsWith('repos/')) ?? '';
    if (args.includes('POST')) {
      if (world.dispatchError && args.includes('return_run_details=true')) {
        return { status: 1, stdout: '', stderr: world.dispatchError };
      }
      return ok(
        args.includes('return_run_details=true') ? JSON.stringify({ workflow_run_id: 12 }) : '\n',
      );
    }
    if (world.notFound[endpoint] > 0) {
      world.notFound[endpoint] -= 1;
      return { status: 1, stdout: '', stderr: 'gh: Not Found (HTTP 404)' };
    }
    const zip = /actions\/artifacts\/(\d+)\/zip$/.exec(endpoint);
    if (zip) return ok(Buffer.from(`zip ${zip[1]}`));
    const key = Object.keys(world.api).find((k) => endpoint.startsWith(k));
    if (!key) return { status: 1, stdout: '', stderr: `no answer for ${endpoint}` };
    const value = world.api[key];
    const next =
      Array.isArray(value) && value.length > 1
        ? value.shift()
        : Array.isArray(value)
          ? value[0]
          : value;
    return ok(JSON.stringify(next));
  }
  if (cmd === 'unzip') {
    const into = args[args.indexOf('-d') + 1];
    const id = String(args[2]).includes('zip') ? '' : '';
    for (const name of world.videos[path.basename(into).split('-')[0]] ?? []) {
      const file = path.join(into, name);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, `video ${id}`);
    }
    return ok('');
  }
  if (cmd === 'ffprobe') {
    if (args.includes('stream=width,height')) return ok('60,60\n');
    if (args.includes('frame=pts_time')) return ok(world.frames.map((_, i) => `${i},`).join('\n'));
    return ok('10\n');
  }
  if (cmd === 'ffmpeg') {
    if (args.includes('-filters')) return ok(world.drawtext ? ' T.C drawtext  V->V\n' : '');
    if (args.some((a) => a.includes('showinfo'))) {
      return ok(
        '',
        [
          '[Parsed_showinfo_1 @ 0] n:0 pts:0 pts_time:0',
          '[Parsed_showinfo_1 @ 0] n:1 pts:1 pts_time:2',
          '[Parsed_showinfo_1 @ 0] n:2 pts:2 pts_time:4',
        ].join('\n'),
      );
    }
    const out = args.at(-1) ?? '';
    if ([...world.failing].some((f) => out.endsWith(f)))
      return { status: 1, stdout: '', stderr: 'broken' };
    writeFileSync(out, world.gifBytes === 6 ? 'GIF89a' : Buffer.alloc(world.gifBytes));
    return ok('');
  }
  if (cmd === 'curl') return ok(world.curl);
  return { status: 127, stdout: '', stderr: `no ${cmd}` };
}

vi.mock('node:child_process', () => ({
  spawnSync: vi.fn((cmd: string, args: string[], opts?: unknown) => answer(cmd, args, opts)),
  spawn: vi.fn((cmd: string, args: string[]) => {
    world.asked.push([cmd, ...args]);
    const child = Object.assign(new EventEmitter(), { stdout: Readable.from(world.frames) });
    child.stdout.on('end', () => setImmediate(() => child.emit('close', world.decodeCode)));
    return child;
  }),
}));
vi.mock('node:timers/promises', () => ({
  setTimeout: vi.fn(async (ms: number) => {
    world.sleeps.push(ms);
  }),
}));
vi.mock('./publish.ts', async (actual) => ({
  ...(await actual()),
  publishFiles: vi.fn((_git: unknown, files: [string, string][]) => {
    world.asked.push(['publish', ...files.map(([file]) => file)]);
    return 'cafe';
  }),
}));

const videos = await import('./videos.ts');
const { gifFilter, keptStretches, touchSpans, videoSideBySideFilter } = await import('./video.ts');
const { parseSettings } = await import('./settings.ts');
const { publishFiles } = await import('./publish.ts');
const { main, parseVideoArgs, timing } = videos;

const settings = parseSettings({ source: 'ci-videos', cellWidth: 260 });
// A frame of the decoder's 20 x 20 output: blank, or with the ring in it.
const blank = () => Buffer.alloc(20 * 20 * 3, 255);
const ringed = () => Buffer.from(Array.from({ length: 20 * 20 }, () => [0xe1, 0x1d, 0x48]).flat());

let stdout: MockInstance;
let stderr: MockInstance;
beforeEach(() => {
  Object.assign(timing, { pollMs: 1, waitLimitMs: 1000, startLimitMs: 1000 });
  world.asked = [];
  world.dispatchError = null;
  world.decodeCode = 0;
  world.drawtext = true;
  world.curl = '200';
  world.failing = new Set();
  world.notFound = {};
  world.opts = [];
  world.custom = null;
  world.sleeps = [];
  world.gifBytes = 6;
  world.frames = [blank(), ringed(), blank()];
  world.videos = {
    after: ['swipe.mp4', 'new-sheet.mp4'],
    before: ['swipe.mp4', 'failed/broken.mp4'],
  };
  world.api = {
    'repos/jbhirsh/sift/pulls/7': { head: { sha: 'a'.repeat(40) } },
    'repos/jbhirsh/sift/actions/workflows/ci.yml/runs?head_sha': [
      { workflow_runs: [] },
      { workflow_runs: [{ id: 11 }] },
    ],
    'repos/jbhirsh/sift/actions/workflows/ci.yml/runs?event=workflow_dispatch': {
      workflow_runs: [{ id: 5 }],
    },
    'repos/jbhirsh/sift/actions/runs/11/artifacts': {
      artifacts: [{ id: 101, name: 'ios-gif-videos' }],
    },
    'repos/jbhirsh/sift/actions/runs/12/artifacts': {
      artifacts: [{ id: 102, name: 'ios-gif-videos' }],
    },
    'repos/jbhirsh/sift/actions/runs/11': [
      { id: 11, status: 'in_progress' },
      { id: 11, status: 'completed', conclusion: 'success' },
    ],
    'repos/jbhirsh/sift/actions/runs/12': { id: 12, status: 'completed', conclusion: 'failure' },
  };
  stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
});
afterEach(() => vi.restoreAllMocks());

const logged = () => stderr.mock.calls.map(([line]) => String(line)).join('');
const asked = (cmd: string) => world.asked.filter(([c]) => c === cmd);

describe('parseVideoArgs', () => {
  const defaults = { width: 360, fps: 15 };

  it('takes the PR number, with the width and frame rate from the settings', () => {
    expect(parseVideoArgs(['189'], defaults)).toEqual({
      pr: 189,
      repo: undefined,
      sideBySide: false,
      width: 360,
      fps: 15,
      noBefore: false,
    });
  });

  it('takes each option, in any order', () => {
    expect(
      parseVideoArgs(
        ['--side-by-side', '--width', '300', '42', '--fps', '12', '--repo', 'a-b/c.d'],
        defaults,
      ),
    ).toEqual({ pr: 42, repo: 'a-b/c.d', sideBySide: true, width: 300, fps: 12, noBefore: false });
    expect(parseVideoArgs(['7', '--no-before'], defaults).noBefore).toBe(true);
    expect(parseVideoArgs(['7', '--out', 'pr-gif'], defaults).out).toBe('pr-gif');
    expect(
      parseVideoArgs(
        ['7', '--after-run', '11', '--head', 'b'.repeat(40), '--only', 'swipe,new-sheet'],
        defaults,
      ),
    ).toMatchObject({ afterRun: 11, head: 'b'.repeat(40), only: ['swipe', 'new-sheet'] });
  });

  it.each([
    [[], 'Give the PR number'],
    [['1', '2'], 'Unknown argument: 2'],
    [['1', '--wat'], 'Unknown argument: --wat'],
    [['1', '--width'], '--width needs a whole number above 0'],
    [['1', '--fps', '0'], '--fps needs a whole number above 0'],
    [['1', '--width', '2.5'], '--width'],
    [['1', '--repo', 'no slash'], '--repo needs owner/name'],
    [['1', '--repo', 'a/b; rm -rf /'], '--repo needs owner/name'],
    [['1', '--side-by-side', '--no-before'], '--side-by-side needs a before'],
    [['1', '--out'], '--out needs a folder'],
    [['1', '--out', '--no-before'], '--out needs a folder'],
    [['1', '--after-run', 'x'], '--after-run needs a whole number above 0'],
    [['1', '--head', 'abc1234'], '--head needs a full commit SHA'],
    [['1', '--head'], '--head needs a full commit SHA'],
    [['1', '--only'], '--only needs scenario names'],
    [['1', '--only', 'a,../b'], '--only needs scenario names'],
  ])('turns away %j', (argv, why) => {
    expect(() => parseVideoArgs(argv, defaults)).toThrow(why);
  });
});

describe('main', () => {
  it("records main's run for before, cuts each video's waits, makes the GIFs, publishes, prints the table", async () => {
    await main(['7', '--side-by-side'], { root: '/app', settings });
    // The run by hand on main: the settings' inputs and the PR's head.
    const dispatch = asked('gh').find((a) => a.includes('POST')) ?? [];
    expect(dispatch).toEqual(
      expect.arrayContaining([
        'inputs[gifs_only]=true',
        `inputs[gif_scenarios_from]=${'a'.repeat(40)}`,
        'ref=main',
      ]),
    );
    expect(logged()).toContain('run 12 ended failure; using its videos anyway');
    expect(logged()).toContain("run 12's broken stopped before its last step; no GIF of it");
    expect(logged()).toContain('swipe.mp4: 1 touch stretch(es) kept');
    expect(logged()).toContain(
      'new-sheet: main has no recording of it (a new scenario?); after only',
    );
    // Every recording's waits cut, by the ring, before its GIF.
    expect(asked('ffmpeg').filter((a) => a.includes('[cut]'))).toHaveLength(3);
    expect(world.asked.find(([c]) => c === 'publish')).toEqual([
      'publish',
      '7/new-sheet-after.gif',
      '7/swipe-after.gif',
      '7/swipe-before.gif',
      '7/swipe-side-by-side.gif',
    ]);
    expect(vi.mocked(publishFiles).mock.calls[0][2]).toMatchObject({
      branch: 'screenshots',
      push: true,
    });
    const table = String(stdout.mock.calls.at(-1)?.[0]);
    expect(table).toContain(
      '| swipe | <img src="https://raw.githubusercontent.com/jbhirsh/sift/cafe/7/swipe-side-by-side.gif" width="520"> |',
    );
    expect(table).toContain(
      '| new-sheet | (none) | <img src="https://raw.githubusercontent.com/jbhirsh/sift/cafe/7/new-sheet-after.gif" width="260"> |',
    );
  });

  it('leaves the GIFs in --out, one folder a scenario, and publishes nothing', async () => {
    const out = path.join(mkdtempSync(path.join(tmpdir(), 'videos-out-')), 'pr-gif');
    await main(['7', '--side-by-side', '--out', out], { root: '/app', settings });
    expect(world.asked.some(([c]) => c === 'publish')).toBe(false);
    expect(asked('curl')).toEqual([]);
    expect(stdout).not.toHaveBeenCalled();
    expect(readdirSync(out).sort()).toEqual(['new-sheet', 'swipe']);
    expect(readdirSync(path.join(out, 'swipe')).sort()).toEqual([
      'swipe-after.gif',
      'swipe-before.gif',
      'swipe-side-by-side.gif',
    ]);
    expect(readdirSync(path.join(out, 'new-sheet'))).toEqual(['new-sheet-after.gif']);
    expect(readFileSync(path.join(out, 'swipe', 'swipe-after.gif'), 'utf8')).toBe('GIF89a');
    expect(logged()).toContain(`GIFs for 2 scenario(s) left in ${out}/, nothing published`);
  });

  it('takes the given run for after, the given commit for both, and only the named scenarios', async () => {
    const out = path.join(mkdtempSync(path.join(tmpdir(), 'videos-out-')), 'pr-gif');
    world.api['repos/jbhirsh/sift/actions/runs/11'] = {
      id: 11,
      status: 'completed',
      conclusion: 'success',
    };
    const head = 'b'.repeat(40);
    await main(['7', '--out', out, '--after-run', '11', '--head', head, '--only', 'swipe,gone'], {
      root: '/app',
      settings,
    });
    // No search for the head's run, and no read of the PR's head.
    const endpoints = asked('gh').map((a) => a.find((x) => x.startsWith('repos/')) ?? '');
    expect(endpoints.some((e) => e.includes('runs?head_sha'))).toBe(false);
    expect(endpoints.some((e) => e.endsWith('/pulls/7'))).toBe(false);
    const dispatch = asked('gh').find((a) => a.includes('POST')) ?? [];
    expect(dispatch).toContain(`inputs[gif_scenarios_from]=${head}`);
    expect(readdirSync(out)).toEqual(['swipe']);
    expect(logged()).toContain('run 11 has no finished recording of gone; no GIF of it');
    expect(logged()).not.toContain('no finished recording of swipe');
    // Only the kept scenario's videos are cut: swipe, before and after.
    expect(asked('ffmpeg').filter((x) => x.includes('[cut]'))).toHaveLength(2);

    // A run with none of them starts nothing on main.
    world.asked = [];
    await expect(
      main(['7', '--out', out, '--after-run', '11', '--head', head, '--only', 'gone'], {
        root: '/app',
        settings,
      }),
    ).rejects.toThrow('The PR run recorded no GIF scenarios');
    expect(asked('gh').some((x) => x.includes('POST'))).toBe(false);
  });

  it('skips the before for a new screen, asks again without run details, warns of a link that fails', async () => {
    world.curl = '404';
    world.frames = [blank(), blank()];
    await main(['7', '--no-before', '--repo', 'jbhirsh/sift'], { root: '/app', settings });
    expect(asked('gh').some((a) => a.includes('POST'))).toBe(false);
    expect(asked('git')).toHaveLength(1);
    expect(logged()).toContain('no drawn touch found');
    expect(logged()).toContain('7/swipe-after.gif answered 404');
  });

  it('finds the run it started when GitHub won’t name it', async () => {
    world.dispatchError = 'HTTP 422: return_run_details is not a permitted key';
    world.api['repos/jbhirsh/sift/actions/workflows/ci.yml/runs?event=workflow_dispatch'] = [
      { workflow_runs: [{ id: 5 }] },
      { workflow_runs: [{ id: 5 }] },
      { workflow_runs: [{ id: 12 }, { id: 5 }] },
    ];
    await main(['7'], { root: '/app', settings });
    expect(asked('gh').filter((a) => a.includes('POST'))).toHaveLength(2);
    expect(world.asked.find(([c]) => c === 'publish')).toContain('7/swipe-before.gif');
  });

  it('keeps a video whole when cutting fails, and goes on without a GIF that fails', async () => {
    world.decodeCode = 1;
    world.failing = new Set(['new-sheet-after.gif']);
    await main(['7'], { root: '/app', settings });
    expect(logged()).toContain(
      'cutting its waits failed (decoding swipe.mp4 failed); keeping it whole',
    );
    expect(logged()).toContain('warning: new-sheet (after): ffmpeg');
    expect(world.asked.find(([c]) => c === 'publish')).toEqual([
      'publish',
      '7/swipe-after.gif',
      '7/swipe-before.gif',
    ]);
  });

  it('stops on what it cannot get past', async () => {
    await expect(main(['7', '--repo', 'someone/else'], { root: '/app', settings })).rejects.toThrow(
      "This clone's origin (https://github.com/jbhirsh/sift.git) isn't someone/else",
    );
    world.drawtext = false;
    await expect(main(['7', '--side-by-side'], { root: '/app', settings })).rejects.toThrow(
      'lacks (build it with freetype)',
    );
    world.drawtext = true;
    world.dispatchError = 'HTTP 403: forbidden';
    await expect(main(['7'], { root: '/app', settings })).rejects.toThrow(
      'Starting the run on main failed: HTTP 403',
    );
    world.dispatchError = null;
    world.api['repos/jbhirsh/sift/actions/runs/12'] = {
      id: 12,
      status: 'completed',
      conclusion: 'cancelled',
    };
    await expect(main(['7'], { root: '/app', settings })).rejects.toThrow('Run 12 was cancelled');
    world.api['repos/jbhirsh/sift/actions/runs/12'] = {
      id: 12,
      status: 'completed',
      conclusion: 'success',
    };
    world.api['repos/jbhirsh/sift/actions/runs/11/artifacts'] = { artifacts: [] };
    await expect(main(['7'], { root: '/app', settings })).rejects.toThrow(
      'Run 11 has no ios-gif-videos artifact',
    );
    world.api['repos/jbhirsh/sift/actions/runs/11/artifacts'] = {
      artifacts: [{ id: 101, name: 'ios-gif-videos' }],
    };
    world.videos.after = [];
    await expect(main(['7', '--no-before'], { root: '/app', settings })).rejects.toThrow(
      'recorded no GIF scenarios',
    );
    world.videos.after = ['swipe.mp4'];
    world.failing = new Set(['swipe-after.gif']);
    await expect(main(['7', '--no-before'], { root: '/app', settings })).rejects.toThrow(
      'No GIF could be made',
    );
  });

  it('gives up waiting on a run that never finishes or starts', async () => {
    Object.assign(timing, { waitLimitMs: 5, startLimitMs: 5 });
    world.api['repos/jbhirsh/sift/actions/runs/11'] = { id: 11, status: 'queued' };
    await expect(videos.waitForRun('jbhirsh/sift', 11)).rejects.toThrow(
      'Run 11 still queued after',
    );
    world.api['repos/jbhirsh/sift/actions/workflows/ci.yml/runs?head_sha'] = { workflow_runs: [] };
    await expect(videos.afterRun('jbhirsh/sift', 'ci.yml', 'abc')).rejects.toThrow(
      'No ci.yml run for abc',
    );
    world.dispatchError = 'HTTP 422';
    await expect(videos.beforeRun('jbhirsh/sift', settings.videos, 'abc')).rejects.toThrow(
      'The run on main never started',
    );
  });
});

describe('waitForRun, on a run GitHub doesn’t serve yet', () => {
  const runs = 'repos/jbhirsh/sift/actions/runs/12';
  const reads = (endpoint: string) => world.asked.filter((a) => a.includes(endpoint)).length;

  it('asks again while a run it just started answers 404', async () => {
    world.notFound[runs] = 2;
    world.api[runs] = { id: 12, status: 'completed', conclusion: 'success' };
    await expect(
      videos.waitForRun('jbhirsh/sift', 12, { justStarted: true }),
    ).resolves.toMatchObject({ id: 12 });
    expect(reads(runs)).toBe(3);
  });

  it('keeps the first 500 characters of why a run could not be read', async () => {
    world.custom = (cmd, args) =>
      cmd === 'gh' && args.includes(runs)
        ? { status: 1, stdout: '', stderr: 'z'.repeat(600) }
        : undefined;
    await expect(videos.waitForRun('jbhirsh/sift', 12)).rejects.toThrow(
      new RegExp(`failed: z{500}$`),
    );
  });

  it('fails on a 404 at once for a run it didn’t just start', async () => {
    world.notFound[runs] = 1;
    world.api[runs] = { id: 12, status: 'completed', conclusion: 'success' };
    await expect(videos.waitForRun('jbhirsh/sift', 12)).rejects.toThrow(
      'gh api repos/jbhirsh/sift/actions/runs/12 failed: gh: Not Found (HTTP 404)',
    );
    expect(reads(runs)).toBe(1);
  });

  it('fails on a 404 once the run has been read', async () => {
    world.api[runs] = { id: 12, status: 'in_progress' };
    // The first read happens before waitForRun's first await.
    const waiting = videos.waitForRun('jbhirsh/sift', 12, { justStarted: true });
    world.notFound[runs] = 1;
    await expect(waiting).rejects.toThrow('Not Found');
  });

  it('fails on a 404 past the start limit, and on any other error at once', async () => {
    Object.assign(timing, { startLimitMs: 5 });
    world.notFound[runs] = Number.MAX_SAFE_INTEGER;
    await expect(videos.waitForRun('jbhirsh/sift', 12, { justStarted: true })).rejects.toThrow(
      'Not Found',
    );
    const other = 'repos/jbhirsh/sift/actions/runs/99';
    await expect(videos.waitForRun('jbhirsh/sift', 99, { justStarted: true })).rejects.toThrow(
      'no answer for',
    );
    expect(reads(other)).toBe(1);
  });
});

describe('beforeRun, when GitHub won’t name the run it started', () => {
  const runs = 'repos/jbhirsh/sift/actions/workflows/ci.yml/runs?event=workflow_dispatch';

  it('passes over a run by hand without the videos, such as a mockup run', async () => {
    world.dispatchError = 'HTTP 422';
    world.api[runs] = [{ workflow_runs: [{ id: 5 }] }, { workflow_runs: [{ id: 13 }, { id: 12 }] }];
    // 12, a mockup run, finished with no GIF videos; 13, this one, records them.
    world.api['repos/jbhirsh/sift/actions/runs/12/artifacts'] = {
      artifacts: [{ id: 9, name: 'ios-screenshots' }],
    };
    world.api['repos/jbhirsh/sift/actions/runs/13/artifacts'] = {
      artifacts: [{ id: 103, name: 'ios-gif-videos' }],
    };
    world.api['repos/jbhirsh/sift/actions/runs/13'] = [
      { id: 13, status: 'queued' },
      { id: 13, status: 'completed', conclusion: 'success' },
    ];
    const found = await videos.beforeRun('jbhirsh/sift', settings.videos, 'abc');
    expect(found.id).toBe(13);
    expect(logged()).toContain('run 12 on main has no ios-gif-videos: not the one started here');
    expect(logged()).toContain('waiting on 1 run(s) by hand on main…');
  });

  it('takes a newer finished run with the videos past an older one still queued', async () => {
    world.dispatchError = 'HTTP 422';
    // The list says each run's status: 12, a queued mockup, is ahead of 13.
    world.api[runs] = [
      { workflow_runs: [{ id: 5 }] },
      {
        workflow_runs: [
          { id: 13, status: 'completed', conclusion: 'success' },
          { id: 12, status: 'queued' },
        ],
      },
    ];
    world.api['repos/jbhirsh/sift/actions/runs/13/artifacts'] = {
      artifacts: [{ id: 103, name: 'ios-gif-videos' }],
    };
    const found = await videos.beforeRun('jbhirsh/sift', settings.videos, 'abc');
    expect(found.id).toBe(13);
    // Read from the list: no run of its own was asked for.
    expect(asked('gh').some((a) => a.includes('repos/jbhirsh/sift/actions/runs/12'))).toBe(false);
    expect(asked('gh').some((a) => a.some((x) => x.includes('per_page=30')))).toBe(true);
  });

  it('gives up after one limit for the whole search, naming no run', async () => {
    Object.assign(timing, { waitLimitMs: 5, startLimitMs: 5 });
    world.dispatchError = 'HTTP 422';
    world.api[runs] = [
      { workflow_runs: [{ id: 5 }] },
      { workflow_runs: [{ id: 12, status: 'completed', conclusion: 'success' }] },
      {
        workflow_runs: [
          { id: 14, status: 'in_progress' },
          { id: 12, status: 'completed', conclusion: 'success' },
        ],
      },
    ];
    world.api['repos/jbhirsh/sift/actions/runs/12/artifacts'] = { artifacts: [] };
    const error = await videos.beforeRun('jbhirsh/sift', settings.videos, 'abc').catch((e) => e);
    expect(String(error)).toContain(
      'No run by hand on main since this started finished with ios-gif-videos within',
    );
    expect(String(error)).not.toMatch(/Run \d+/);
    // 12 is passed over once, not each poll.
    expect(logged().match(/run 12 on main has no/g)).toHaveLength(1);
  });
});

describe('parseVideoArgs, on values that only look right', () => {
  const defaults = { width: 360, fps: 15 };
  const sha = 'a'.repeat(40);

  it.each([[`${sha}a`], [`g${sha}`], [`${sha}\n`]])(
    'wants exactly 40 hex digits for --head: %j',
    (bad) => {
      expect(() => parseVideoArgs(['1', '--head', bad], defaults)).toThrow('--head needs');
    },
  );

  it('drops an empty scenario name in --only, and turns away a name with a stray end or start', () => {
    expect(parseVideoArgs(['1', '--only', 'a,,b.c-d'], defaults).only).toEqual(['a', 'b.c-d']);
    expect(() => parseVideoArgs(['1', '--only', 'a!'], defaults)).toThrow('--only needs');
    expect(() => parseVideoArgs(['1', '--only', '.a'], defaults)).toThrow('--only needs');
    expect(() => parseVideoArgs(['1', '--only', ','], defaults)).toThrow('--only needs');
  });

  it.each([['a b/c'], ['a/b c'], ['a/b/c'], ['a/'], ['/b']])('turns away --repo %j', (bad) => {
    expect(() => parseVideoArgs(['1', '--repo', bad], defaults)).toThrow('--repo needs owner/name');
  });

  it.each([['12x'], ['x12'], ['1 2']])('reads %j as no PR number', (bad) => {
    expect(() => parseVideoArgs([bad], defaults)).toThrow(`Unknown argument: ${bad}`);
  });
});

describe('run', () => {
  it('starts the command in its folder, reading up to 64 MiB of its output', () => {
    world.custom = (cmd) => (cmd === 'tool' ? { status: 0, stdout: 'out', stderr: '' } : undefined);
    expect(videos.run('tool', ['a'], { cwd: '/some/where' })).toEqual({
      status: 0,
      stdout: 'out',
      stderr: '',
    });
    expect(world.opts.at(-1)).toEqual({
      cwd: '/some/where',
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
  });

  it('says which command failed, with its first four arguments and the first 500 characters of why', () => {
    world.custom = () => ({ status: 2, stdout: 'from stdout', stderr: 'x'.repeat(600) });
    let message = '';
    try {
      videos.run('tool', ['1', '2', '3', '4', '5']);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toBe(`tool 1 2 3 4 failed: ${'x'.repeat(500)}`);
  });

  it('falls back to stdout when stderr is empty, and returns a failure it was told to allow', () => {
    world.custom = () => ({ status: 2, stdout: 'only stdout', stderr: '' });
    expect(() => videos.run('tool', [])).toThrow('tool  failed: only stdout');
    expect(videos.run('tool', [], { allowFail: true }).status).toBe(2);
  });
});

describe('waitForRun, as it reports and where it stops', () => {
  const runs = 'repos/jbhirsh/sift/actions/runs/12';

  it('says what a run is doing while it waits, and says nothing of a success', async () => {
    world.api[runs] = [
      { id: 12, status: 'in_progress' },
      { id: 12, status: 'completed', conclusion: 'success' },
    ];
    await videos.waitForRun('jbhirsh/sift', 12);
    expect(logged()).toBe('  run 12: in_progress…\n');
    expect(world.sleeps).toEqual([1]);
  });

  it('says a run it just started is not readable yet', async () => {
    world.notFound[runs] = 1;
    world.api[runs] = { id: 12, status: 'completed', conclusion: 'success' };
    await videos.waitForRun('jbhirsh/sift', 12, { justStarted: true });
    expect(logged()).toBe('  run 12: not readable yet…\n');
  });

  it('asks again at the start limit itself, and gives up at a limit read as hours', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(5000);
    Object.assign(timing, { startLimitMs: 0, waitLimitMs: 0 });
    world.notFound[runs] = 1;
    world.api[runs] = [
      { id: 12, status: 'queued' },
      { id: 12, status: 'completed', conclusion: 'success' },
    ];
    await expect(
      videos.waitForRun('jbhirsh/sift', 12, { justStarted: true }),
    ).resolves.toMatchObject({ id: 12 });

    const now = vi.spyOn(Date, 'now');
    now.mockReset();
    now.mockReturnValueOnce(0).mockReturnValue(2 * 3_600_000 + 1);
    Object.assign(timing, { waitLimitMs: 2 * 3_600_000 });
    world.api[runs] = { id: 12, status: 'queued' };
    await expect(videos.waitForRun('jbhirsh/sift', 12)).rejects.toThrow(
      'Run 12 still queued after 2 h',
    );
  });
});

describe('afterRun', () => {
  const heads = 'repos/jbhirsh/sift/actions/workflows/ci.yml/runs?head_sha';

  it('names the commit by its first seven characters while it waits, and waits at the limit itself', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(5000);
    Object.assign(timing, { waitLimitMs: 0 });
    world.api[heads] = [{ workflow_runs: [] }, { workflow_runs: [{ id: 11 }] }];
    await expect(
      videos.afterRun('jbhirsh/sift', 'ci.yml', 'abcdef0'.padEnd(40, '1')),
    ).resolves.toEqual({
      id: 11,
    });
    expect(logged()).toBe('  waiting for ci.yml to start on abcdef0…\n');
  });
});

describe('downloadVideos', () => {
  const into = () => mkdtempSync(path.join(tmpdir(), 'videos-dl-'));

  it('downloads the artifact as bytes, up to 1 GiB, saves it as videos.zip, and warns of nothing when none stopped early', () => {
    world.api['repos/jbhirsh/sift/actions/runs/11/artifacts'] = {
      artifacts: [{ id: 101, name: 'ios-gif-videos' }],
    };
    world.videos.dl = ['swipe.mp4', 'notes.txt'];
    const dir = path.join(into(), 'dl-x');
    mkdirSync(dir);
    const found = videos.downloadVideos('jbhirsh/sift', 11, 'ios-gif-videos', dir);
    expect(found).toEqual({ swipe: path.join(dir, 'swipe.mp4') });
    expect(readFileSync(path.join(dir, 'videos.zip'), 'utf8')).toBe('zip 101');
    const zipCall = world.asked.findIndex((a) => a.some((x) => x.endsWith('/artifacts/101/zip')));
    expect(world.opts[zipCall]).toEqual({ maxBuffer: 1024 ** 3 });
    expect(logged()).toBe('');
  });

  it('fails when the download does', () => {
    world.api['repos/jbhirsh/sift/actions/runs/11/artifacts'] = {
      artifacts: [{ id: 101, name: 'ios-gif-videos' }],
    };
    world.custom = (_cmd, args) =>
      args.some((a) => a.endsWith('/zip')) ? { status: 1, stdout: '', stderr: 'no' } : undefined;
    expect(() => videos.downloadVideos('jbhirsh/sift', 11, 'ios-gif-videos', into())).toThrow(
      'Downloading the videos of run 11 failed',
    );
  });
});

describe('beforeRun, on what it asks and where it waits', () => {
  const list = 'repos/jbhirsh/sift/actions/workflows/ci.yml/runs?event=workflow_dispatch';
  const artifacts = (id: number) => `repos/jbhirsh/sift/actions/runs/${id}/artifacts`;
  const hasVideos = { artifacts: [{ id: 1, name: 'ios-gif-videos' }] };
  const done = { status: 'completed', conclusion: 'success' };
  const posts = () => asked('gh').filter((a) => a.includes('POST'));

  it('asks again without run details only when the first answer is a failure naming them', async () => {
    // A success that merely mentions 422 in its stderr is taken as it is.
    world.custom = (cmd, args) =>
      cmd === 'gh' && args.includes('POST')
        ? { status: 0, stdout: '{"workflow_run_id": 21}', stderr: 'note: 422' }
        : undefined;
    world.api[list] = { workflow_runs: [] };
    await expect(videos.beforeRun('jbhirsh/sift', settings.videos, 'abc')).resolves.toEqual({
      id: 21,
    });
    expect(posts()).toHaveLength(1);
  });

  it('keeps the first 500 characters of why a dispatch failed', async () => {
    world.custom = (cmd, args) =>
      cmd === 'gh' && args.includes('POST')
        ? { status: 1, stdout: '', stderr: 'y'.repeat(600) }
        : undefined;
    world.api[list] = { workflow_runs: [] };
    await expect(videos.beforeRun('jbhirsh/sift', settings.videos, 'abc')).rejects.toThrow(
      new RegExp(`^Starting the run on main failed: y{500}$`),
    );
  });

  it('takes the oldest finished run with the videos, however the list is ordered', async () => {
    world.dispatchError = 'HTTP 422';
    world.api[list] = [
      { workflow_runs: [{ id: 5 }] },
      { workflow_runs: [{ id: 15, ...done }, { id: 13, ...done }, { id: 14, ...done }, { id: 5 }] },
    ];
    for (const id of [13, 14, 15]) world.api[artifacts(id)] = hasVideos;
    await expect(videos.beforeRun('jbhirsh/sift', settings.videos, 'abc')).resolves.toMatchObject({
      id: 13,
    });
  });

  it('polls a run it cannot read from the list, newest last passed over, never saying it waits on none', async () => {
    world.dispatchError = 'HTTP 422';
    world.api[list] = [
      { workflow_runs: [{ id: 5 }] },
      { workflow_runs: [{ id: 12, ...done }, { id: 5 }] },
      { workflow_runs: [{ id: 13, ...done }, { id: 12, ...done }, { id: 5 }] },
    ];
    world.api[artifacts(12)] = { artifacts: [] };
    world.api[artifacts(13)] = hasVideos;
    await videos.beforeRun('jbhirsh/sift', settings.videos, 'abc');
    expect(logged()).toBe('  run 12 on main has no ios-gif-videos: not the one started here\n');
    expect(logged()).not.toContain('waiting on 0');
  });

  it('waits one poll long for a run that has not shown, five seconds at most', async () => {
    world.dispatchError = 'HTTP 422';
    timing.pollMs = 30_000;
    world.api[list] = [
      { workflow_runs: [{ id: 5 }] },
      { workflow_runs: [{ id: 5 }] },
      { workflow_runs: [{ id: 12, status: 'queued' }, { id: 5 }] },
      { workflow_runs: [{ id: 12, ...done }, { id: 5 }] },
    ];
    world.api[artifacts(12)] = hasVideos;
    await videos.beforeRun('jbhirsh/sift', settings.videos, 'abc');
    // Not seen yet: five seconds; seen: the poll.
    expect(world.sleeps).toEqual([5000, 30_000]);
    expect(logged()).toContain('waiting on 1 run(s) by hand on main…');
  });

  it('only gives up on a run that never showed after the start limit, and on one that never finishes after the wait limit', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(5000);
    world.dispatchError = 'HTTP 422';
    Object.assign(timing, { startLimitMs: 0, waitLimitMs: 0 });
    world.api[list] = [
      { workflow_runs: [{ id: 5 }] },
      { workflow_runs: [{ id: 5 }] },
      { workflow_runs: [{ id: 12, status: 'queued' }, { id: 5 }] },
      { workflow_runs: [{ id: 12, ...done }, { id: 5 }] },
    ];
    world.api[artifacts(12)] = hasVideos;
    await expect(videos.beforeRun('jbhirsh/sift', settings.videos, 'abc')).resolves.toMatchObject({
      id: 12,
    });
  });

  it('says its limit in hours', async () => {
    world.dispatchError = 'HTTP 422';
    Object.assign(timing, { waitLimitMs: 3_600_000 });
    const now = vi.spyOn(Date, 'now');
    now.mockReturnValueOnce(0).mockReturnValue(3_600_001);
    world.api[list] = [
      { workflow_runs: [{ id: 5 }] },
      { workflow_runs: [{ id: 12, status: 'queued' }, { id: 5 }] },
    ];
    await expect(videos.beforeRun('jbhirsh/sift', settings.videos, 'abc')).rejects.toThrow(
      'finished with ios-gif-videos within 1 h',
    );
  });
});

describe('ringCounts', () => {
  const ring: [number, number, number] = [0xe1, 0x1d, 0x48];

  it('counts the ring pixels of each frame, at a third of the size, whatever the chunks', async () => {
    const all = Buffer.concat([blank(), ringed(), blank()]);
    // Cut mid-frame, so a frame is put together from two chunks.
    world.frames = [all.subarray(0, 700), all.subarray(700)];
    world.custom = (cmd, args) =>
      cmd === 'ffprobe' && args.includes('frame=pts_time')
        ? { status: 0, stdout: '0,\n1,\n2,\n', stderr: '' }
        : undefined;
    const found = await videos.ringCounts('/v/swipe.mp4', ring);
    expect(found).toEqual({ times: [0, 1, 2], counts: [0, 400, 0] });
    const decode = asked('ffmpeg').find((a) => a.includes('rawvideo'));
    expect(decode).toEqual([
      'ffmpeg',
      '-v',
      'error',
      '-i',
      '/v/swipe.mp4',
      '-vf',
      'scale=20:20',
      '-fps_mode',
      'passthrough',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      '-',
    ]);
    expect(asked('ffprobe')).toEqual([
      [
        'ffprobe',
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=width,height',
        '-of',
        'csv=p=0',
        '/v/swipe.mp4',
      ],
      [
        'ffprobe',
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'frame=pts_time',
        '-of',
        'csv=p=0',
        '/v/swipe.mp4',
      ],
    ]);
  });

  it('takes a frame whose bytes are exactly the size, and keeps a time for each frame decoded only', async () => {
    world.frames = [ringed()];
    world.custom = (cmd, args) =>
      cmd === 'ffprobe' && args.includes('frame=pts_time')
        ? { status: 0, stdout: '0.5,\n1.5,\n2.5,\n', stderr: '' }
        : undefined;
    expect(await videos.ringCounts('/v/a.mp4', ring)).toEqual({ times: [0.5], counts: [400] });
  });

  it('takes a time as a number only up to its closing comma', async () => {
    world.custom = (cmd, args) =>
      cmd === 'ffprobe' && args.includes('frame=pts_time')
        ? { status: 0, stdout: '0.5,\n1,5\n 2,\n', stderr: '' }
        : undefined;
    expect((await videos.ringCounts('/v/a.mp4', ring)).times).toEqual([0.5, NaN, 2]);
  });

  it('rounds the decoded size to an even number of pixels', async () => {
    world.custom = (cmd, args) =>
      cmd === 'ffprobe' && args.includes('stream=width,height')
        ? { status: 0, stdout: '402,874\n', stderr: '' }
        : undefined;
    world.frames = [];
    await videos.ringCounts('/v/a.mp4', ring);
    const decode = asked('ffmpeg').find((a) => a.includes('rawvideo')) ?? [];
    expect(decode).toContain('scale=134:292');
  });
});

describe('cutWaits', () => {
  const ring: [number, number, number] = [0xe1, 0x1d, 0x48];
  const dir = () => {
    const d = path.join(mkdtempSync(path.join(tmpdir(), 'videos-cut-')), 'a.mp4.d');
    mkdirSync(d);
    return d;
  };

  it('writes the cut video beside the original, replacing only the last .mp4, and says what it kept', async () => {
    const d = dir();
    const video = path.join(d, 'swipe.mp4');
    const out = await videos.cutWaits(video, ring);
    expect(out).toBe(path.join(d, 'swipe.cut.mp4'));
    const cut = asked('ffmpeg').find((a) => a.includes('[cut]')) ?? [];
    expect(cut.at(-1)).toBe(out);
    expect(cut).toEqual(
      expect.arrayContaining(['-i', video, '-map', '[cut]', '-fps_mode', 'vfr', '-crf', '12']),
    );
    expect(logged()).toMatch(/^ {2}swipe\.mp4: 1 touch stretch\(es\) kept, [\d.]+ s of 10\.0 s\n$/);
  });

  it('adds up what each stretch keeps', async () => {
    world.frames = [blank(), ringed(), blank(), blank(), blank(), ringed(), blank()];
    world.custom = (cmd, args) =>
      cmd === 'ffprobe' && args.includes('frame=pts_time')
        ? { status: 0, stdout: '0,\n1,\n2,\n20,\n21,\n22,\n23,\n', stderr: '' }
        : cmd === 'ffprobe' && args.includes('format=duration')
          ? { status: 0, stdout: '30\n', stderr: '' }
          : undefined;
    await videos.cutWaits(path.join(dir(), 'swipe.mp4'), ring);
    const stretches =
      keptStretches(touchSpans([0, 1, 2, 20, 21, 22, 23], [0, 400, 0, 0, 0, 400, 0]), 30) ?? [];
    const kept = stretches.reduce((sum, w) => sum + w.end - w.start, 0);
    expect(stretches.length).toBeGreaterThan(1);
    expect(logged()).toBe(
      `  swipe.mp4: ${stretches.length} touch stretch(es) kept, ${kept.toFixed(1)} s of 30.0 s\n`,
    );
  });

  it('keeps the video whole, and says so, when no touch shows', async () => {
    world.frames = [blank(), blank()];
    const video = path.join(dir(), 'swipe.mp4');
    expect(await videos.cutWaits(video, ring)).toBe(video);
    expect(logged()).toBe(
      '  swipe.mp4: no drawn touch found (were touches drawn?); keeping its whole length\n',
    );
    expect(asked('ffmpeg').some((a) => a.includes('[cut]'))).toBe(false);
  });
});

describe('makeGif and makeSideBySide', () => {
  const options = { width: 300, fps: 12 };
  const shows = (...times: number[]) => ({
    status: 1,
    stdout: '',
    stderr: times.map((t, n) => `[Parsed_showinfo_1 @ 0] n:${n} pts:${n} pts_time:${t}`).join('\n'),
  });
  const FONT_FILES = [
    '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
    '/System/Library/Fonts/Supplemental/Arial Bold.ttf',
  ];
  const font = FONT_FILES.find((f) => existsSync(f)) ?? null;

  it('cuts the window, holds the last frame as long as it was on screen, and reads a failing probe', () => {
    world.custom = (cmd, args) =>
      cmd === 'ffmpeg' && args.some((a) => a.includes('showinfo')) ? shows(0, 3, 4) : undefined;
    const dir = mkdtempSync(path.join(tmpdir(), 'videos-gif-'));
    const out = path.join(dir, 'x.gif');
    const made = videos.makeGif('/v/x.mp4', out, options);
    expect(made).toEqual({ times: [0, 3, 4], window: { start: 2.5, end: 5 } });
    const call = asked('ffmpeg').find((a) => a.at(-1) === out) ?? [];
    expect(call).toEqual([
      'ffmpeg',
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-ss',
      '2.5',
      '-to',
      '5',
      '-i',
      '/v/x.mp4',
      '-vf',
      gifFilter(options),
      '-fps_mode',
      'vfr',
      '-final_delay',
      '100',
      '-loop',
      '0',
      out,
    ]);
  });

  it('refuses a video where nothing changed', () => {
    world.custom = (cmd, args) =>
      cmd === 'ffmpeg' && args.some((a) => a.includes('showinfo')) ? shows(0) : undefined;
    expect(() => videos.makeGif('/v/x.mp4', '/nowhere/x.gif', options)).toThrow(
      'nothing ever changed on screen',
    );
  });

  it('joins a pair, the shorter held to the longer, at twice the width and the taller aspect', async () => {
    world.custom = (cmd, args) => {
      if (cmd === 'ffprobe' && args.includes('stream=width,height'))
        return {
          status: 0,
          stdout: args.at(-1)?.includes('before') ? '60,90\n' : '60,120\n',
          stderr: '',
        };
      return undefined;
    };
    const before = {
      video: '/v/before.mp4',
      analysis: { times: [0, 1, 2], window: { start: 0.5, end: 2.5 } },
    };
    const after = {
      video: '/v/after.mp4',
      analysis: { times: [0, 4, 7], window: { start: 3, end: 7.5 } },
    };
    const dir = mkdtempSync(path.join(tmpdir(), 'videos-sbs-'));
    const out = path.join(dir, 'side.gif');
    videos.makeSideBySide(before, after, out, options);
    const call = asked('ffmpeg').find((a) => a.at(-1) === out) ?? [];
    expect(call).toEqual([
      'ffmpeg',
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-i',
      '/v/before.mp4',
      '-i',
      '/v/after.mp4',
      '-filter_complex',
      videoSideBySideFilter(
        { width: 600, fps: 12 },
        before.analysis.window,
        after.analysis.window,
        font,
        2,
      ),
      '-fps_mode',
      'vfr',
      '-final_delay',
      // The longer side's window is 4.5 s and its last change 4 s in.
      '50',
      '-loop',
      '0',
      out,
    ]);
  });
});

describe('main, as it logs, asks and cleans up', () => {
  const leftOver = () => readdirSync(tmpdir()).filter((f) => f.startsWith('pr-gifs-7-'));

  it('reads the origin in the clone, names the PR at seven characters, and warns of nothing when all is well', async () => {
    await main(['7'], { root: '/app', settings });
    const remote = world.asked.findIndex((a) => a[0] === 'git');
    expect(world.asked[remote]).toEqual(['git', 'remote', 'get-url', 'origin']);
    expect(world.opts[remote]).toMatchObject({ cwd: '/app' });
    const log = logged();
    expect(log).toContain('PR #7 at aaaaaaa: waiting for its ci.yml run (after)…\n');
    expect(log).toContain('Recording the same scenarios on main: run 12 (before)…\n');
    for (const quiet of [
      'no finished recording',
      'cutting its waits failed',
      'answered',
      'over 5 MB',
      'main has no recording of swipe',
      'ended success',
    ]) {
      expect(log).not.toContain(quiet);
    }
    expect(leftOver()).toEqual([]);
  });

  it('checks each link with curl, which may fail without stopping it', async () => {
    world.custom = (cmd) =>
      cmd === 'curl' ? { status: 7, stdout: '', stderr: 'down' } : undefined;
    await main(['7'], { root: '/app', settings });
    const curls = asked('curl');
    expect(curls).toHaveLength(3);
    expect(curls[0]).toEqual([
      'curl',
      '-s',
      '-o',
      '/dev/null',
      '-w',
      '%{http_code}',
      'https://raw.githubusercontent.com/jbhirsh/sift/cafe/7/new-sheet-after.gif',
    ]);
    expect(logged()).toContain('warning: 7/new-sheet-after.gif answered \n');
    expect(leftOver()).toEqual([]);
  });

  it('warns of nothing about the size of a GIF under 5 MB', async () => {
    await main(['7', '--no-before'], { root: '/app', settings });
    expect(logged()).not.toContain('  warning: ');
  });

  it('warns of a GIF over 5 MB, and of no other', async () => {
    world.gifBytes = 5 * 1024 * 1024 + 1;
    await main(['7', '--no-before'], { root: '/app', settings });
    expect(logged()).toContain('  warning: pr-gif: 7/swipe-after.gif is 5.0 MB, over 5 MB');
    expect(logged()).not.toContain('main has no recording');
    expect(logged()).not.toContain('Recording the same scenarios');
  });

  it('takes the before from main’s own videos, and waits for a run GitHub is slow to serve', async () => {
    world.notFound['repos/jbhirsh/sift/actions/runs/12'] = 1;
    await main(['7'], { root: '/app', settings });
    const beforeGif = asked('ffmpeg').find((a) => a.at(-1)?.endsWith('swipe-before.gif')) ?? [];
    const afterGif = asked('ffmpeg').find((a) => a.at(-1)?.endsWith('swipe-after.gif')) ?? [];
    expect(beforeGif[beforeGif.indexOf('-i') + 1]).toMatch(/\/before-[^/]*\/swipe\.cut\.mp4$/);
    expect(afterGif[afterGif.indexOf('-i') + 1]).toMatch(/\/after-[^/]*\/swipe\.cut\.mp4$/);
  });

  it('removes its working folder when it fails too', async () => {
    world.videos.after = [];
    await expect(main(['7', '--no-before'], { root: '/app', settings })).rejects.toThrow(
      'recorded no GIF scenarios',
    );
    expect(leftOver()).toEqual([]);
  });
});
