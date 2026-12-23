import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { download, gifGroup, gifKey, gifRefs, renderedBody } from './gifs.ts';

const gif = (w = 2, h = 3, extra = 0) => {
  const bytes = Buffer.alloc(10 + extra);
  bytes.write('GIF89a');
  bytes.writeUInt16LE(w, 6);
  bytes.writeUInt16LE(h, 8);
  return bytes;
};
const asset = (id: string) => `https://github.com/user-attachments/assets/${id}`;
const signed = (id: string) => `https://private-user-images.githubusercontent.com/1/2-${id}.gif?jwt=a&b=c`;
const img = (src: string) => `<p><img alt="x" src="${src.split('&').join('&amp;')}" style="max-width: 100%;"></p>`;

const BODY = [
  `| team-pad | ![GIF: team-pad before](${asset('aaaaaaaa')}) | ![GIF: team-pad after](${asset('bbbbbbbb')}) |`,
  `| sheet_open | ![GIF: sheet_open before and after](${asset('cccccccc')}) |`,
  `![a still](${asset('dddddddd')}) ![GIF: elsewhere after](https://example.com/x.gif)`,
].join('\n');

const group = (over: Partial<Parameters<typeof gifGroup>[0]> = {}) =>
  gifGroup({
    refs: gifRefs(BODY),
    repo: 'o/r',
    kind: 'pr',
    number: 7,
    render: () => ['aaaaaaaa', 'bbbbbbbb', 'cccccccc'].map((id) => img(signed(id))).join(''),
    get: async () => gif(),
    ...over,
  });

describe('gifRefs', () => {
  it('reads each GIF the description shows as an attachment, and nothing else', () => {
    expect(gifRefs(BODY)).toEqual([
      { name: 'team-pad', side: 'before', id: 'aaaaaaaa' },
      { name: 'team-pad', side: 'after', id: 'bbbbbbbb' },
      { name: 'sheet_open', side: 'before and after', id: 'cccccccc' },
    ]);
  });
});

describe('gifKey', () => {
  it('says which GIFs, their names and sides too, and nothing for none', () => {
    const refs = gifRefs(BODY);
    expect(gifKey([])).toBe('');
    expect(gifKey(refs)).toMatch(/^[0-9a-f]{8}$/);
    expect(gifKey(refs)).toBe(gifKey(gifRefs(BODY)));
    for (const change of [{ name: 'x' }, { side: 'after' as const }, { id: 'eeeeeeee' }]) {
      expect(gifKey([{ ...refs[0], ...change }, ...refs.slice(1)])).not.toBe(gifKey(refs));
    }
  });
});

describe('gifGroup', () => {
  it("holds each scenario's GIFs as one card, read through the description's signed addresses", async () => {
    const render = vi.fn(() => ['aaaaaaaa', 'bbbbbbbb', 'cccccccc'].map((id) => img(signed(id))).join(''));
    const get = vi.fn(async () => gif(402, 874));
    const made = await group({ render, get });
    expect(render).toHaveBeenCalledExactlyOnceWith('repos/o/r/pulls/7');
    expect(get.mock.calls).toEqual([[signed('aaaaaaaa')], [signed('bbbbbbbb')], [signed('cccccccc')]]);
    const shown = { src: `data:image/gif;base64,${gif(402, 874).toString('base64')}`, w: 402, h: 874 };
    const view = { size: 'phone', dark: true, boxes: [], changed: [] };
    expect(made).toEqual({
      missing: [],
      group: {
        name: 'GIFs',
        screens: [
          { name: 'Team pad', motion: true, views: [{ ...view, before: shown, after: shown }] },
          { name: 'Sheet open', motion: true, both: true, views: [{ ...view, after: shown }] },
        ],
      },
    });
  });

  it("reads a mockup's description from its issue, and asks nothing with no GIF", async () => {
    const render = vi.fn(() => '');
    await group({ render, kind: 'issue' });
    expect(render).toHaveBeenCalledExactlyOnceWith('repos/o/r/issues/7');
    render.mockClear();
    expect(await group({ render, refs: [] })).toEqual({ group: null, missing: [] });
    expect(render).not.toHaveBeenCalled();
  });

  it('names what it could not have, and takes only GIFs from GitHub', async () => {
    const hosts = [
      img('https://evil.example/aaaaaaaa.gif'),
      img('http://private-user-images.githubusercontent.com/bbbbbbbb.gif'),
      img(signed('cccccccc')),
    ].join('');
    const made = await group({ render: () => hosts, get: async () => Buffer.from('<html>nothing') });
    expect(made.group).toBeNull();
    expect(made.missing).toEqual([
      'team-pad before: the description renders no picture of it',
      'team-pad after: the description renders no picture of it',
      'sheet_open before and after: not a GIF',
    ]);
    expect((await group({ get: async () => Buffer.from('GIF89') })).missing[0]).toContain('not a GIF');
  });

  it('leaves out a scenario short of one side, and keeps the screens when the description fails', async () => {
    const get = async (url: string) => {
      if (url.includes('bbbbbbbb')) throw new Error('404');
      return gif();
    };
    const made = await group({ get });
    expect(made.group?.screens.map((s) => s.name)).toEqual(['Sheet open']);
    expect(made.missing).toEqual(['team-pad after: 404']);
    const render = () => {
      throw new Error('502');
    };
    expect(await group({ render })).toEqual({ group: null, missing: ["the description couldn't be read: 502"] });
  });

  it('keeps the page within its size', async () => {
    const big = async () => gif(1, 1, 14_999_990);
    expect((await group({ get: async () => gif(1, 1, 14_999_991) })).missing[0]).toBe(
      'team-pad before: too large for the page',
    );
    const refs = Array.from({ length: 5 }, () => gifRefs(BODY)[0]);
    expect((await group({ refs, get: big })).missing).toEqual(['team-pad before: the page is full']);
  });
});

describe('download', () => {
  it("returns a file's bytes, and names the host that refused", async () => {
    const fetched = vi.spyOn(globalThis, 'fetch');
    fetched.mockResolvedValueOnce(new Response('abc')).mockResolvedValueOnce(new Response('', { status: 404 }));
    await expect(download(signed('a'))).resolves.toEqual(Buffer.from('abc'));
    await expect(download(signed('a'))).rejects.toThrow('404 from private-user-images.githubusercontent.com');
    fetched.mockRestore();
  });
});

describe('renderedBody', () => {
  it('asks gh for the rendered description, and reads none as empty', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'gh-'));
    writeFileSync(
      path.join(dir, 'gh'),
      '#!/bin/sh\nif [ "$4" = none ]; then echo "{}"; else echo "{\\"body_html\\":\\"$*\\"}"; fi\n',
    );
    chmodSync(path.join(dir, 'gh'), 0o755);
    vi.stubEnv('PATH', `${dir}:${process.env.PATH}`);
    expect(renderedBody('repos/o/r/pulls/7')).toBe('api -H Accept: application/vnd.github.full+json repos/o/r/pulls/7');
    expect(renderedBody('none')).toBe('');
    vi.unstubAllEnvs();
  });
});

describe('what a GIF is read with', () => {
  it('gives the download a time limit', async () => {
    const fetched = vi.fn<typeof fetch>(async () => new Response('x'));
    vi.stubGlobal('fetch', fetched);
    await download('https://github.com/a');
    expect(fetched.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
    vi.unstubAllGlobals();
  });

  it('reads a rendered description of many megabytes', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'gh-'));
    writeFileSync(
      path.join(dir, 'gh'),
      "#!/bin/sh\nprintf '{\"body_html\":\"'\nhead -c 2000000 /dev/zero | tr '\\0' a\nprintf '\"}'\n",
    );
    chmodSync(path.join(dir, 'gh'), 0o755);
    vi.stubEnv('PATH', `${dir}:${process.env.PATH}`);
    expect(renderedBody('repos/o/r/pulls/7')).toHaveLength(2_000_000);
    vi.unstubAllEnvs();
  });

  it("names a card with the scenario's words, however its file is dashed", async () => {
    const html = img(signed('aaaaaaaa'));
    const made = await gifGroup({
      refs: [{ name: '-team--pad_scores-', side: 'after', id: 'aaaaaaaa' }],
      repo: 'o/r',
      kind: 'pr',
      number: 7,
      render: () => html,
      get: async () => gif(402, 874),
    });
    expect(made.group?.screens.map((x) => x.name)).toEqual(['Team pad scores']);
  });
});
