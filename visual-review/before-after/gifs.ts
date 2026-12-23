// The PR's GIFs on its before-and-after page: the ones its description shows, each in a table
// whose pictures' alt text starts `GIF:` (gif/publish.ts). The page holds the files themselves,
// so it needs nothing from anywhere once built. A GIF attached after the page was made changes
// the description, which reviews the PR again, and `gifKey` then says the page is out of date.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import type { PageGroup, Screen, Shown } from './model.ts';

export type Side = 'before' | 'after' | 'before and after';

/** One GIF the description shows: its scenario, which side, and its attachment's id. */
export type GifRef = { name: string; side: Side; id: string };

/** The most one GIF, and all of a page's GIFs, may weigh. */
const MAX_GIF = 15_000_000;
const MAX_ALL = 60_000_000;

/** The GIFs a description shows, in its order. */
export function gifRefs(body: string): GifRef[] {
  const found =
    /!\[GIF: ([^\]\n]{1,100}?) (before and after|before|after)\]\(https:\/\/github\.com\/user-attachments\/assets\/([0-9a-f][0-9a-f-]{7,63})\)/g;
  return [...body.matchAll(found)].map((m) => ({ name: m[1], side: m[2] as Side, id: m[3] }));
}

/** Which GIFs a page holds, as its record says it; empty for none. */
export function gifKey(refs: readonly GifRef[]) {
  if (refs.length === 0) return '';
  const text = refs.map((r) => `${r.name}\0${r.side}\0${r.id}`).join('\n');
  return createHash('sha256').update(text).digest('hex').slice(0, 8);
}

/** Gets a file's bytes. */
export type Download = (url: string) => Promise<Buffer>;

export const download: Download = async (url) => {
  const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`${res.status} from ${new URL(url).host}`);
  return Buffer.from(await res.arrayBuffer());
};

/** A description as GitHub renders it, by its API route (GH_TOKEN from the environment). */
export type Render = (route: string) => string;

export const renderedBody: Render = (route) => {
  const out = execFileSync('gh', ['api', '-H', 'Accept: application/vnd.github.full+json', route], {
    encoding: 'utf8',
    timeout: 30_000,
    maxBuffer: 32 * 1024 * 1024,
  });
  return (JSON.parse(out) as { body_html?: string }).body_html ?? '';
};

/** Where an attachment can be read: the signed address in the description's rendered HTML. */
function sourceOf(html: string, id: string) {
  // the hosts GitHub serves a description's attachments from
  const hosts = ['private-user-images.githubusercontent.com', 'user-images.githubusercontent.com', 'github.com'];
  for (const [, src] of html.matchAll(/<img\b[^>]*?\ssrc="([^"]+)"/g)) {
    const url = URL.parse(src.replaceAll('&amp;', '&'));
    if (url?.protocol === 'https:' && hosts.includes(url.host) && url.pathname.includes(id)) return url.href;
  }
  return null;
}

function shownGif(bytes: Buffer): Shown {
  if (bytes.length < 10 || bytes.toString('latin1', 0, 4) !== 'GIF8') throw new Error('not a GIF');
  if (bytes.length > MAX_GIF) throw new Error('too large for the page');
  return {
    src: `data:image/gif;base64,${bytes.toString('base64')}`,
    w: bytes.readUInt16LE(6),
    h: bytes.readUInt16LE(8),
  };
}

function words(name: string) {
  const text = name.replace(/[-_]+/g, ' ').trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * The page's GIFs group, or null with none to show, and the names of those that couldn't be had.
 *
 * @param options `repo`: owner/name; `kind`, `number`: whose description shows them
 */
export async function gifGroup({
  refs,
  repo,
  kind,
  number,
  render = renderedBody,
  get = download,
}: {
  refs: readonly GifRef[];
  repo: string;
  kind: 'pr' | 'issue';
  number: number;
  render?: Render;
  get?: Download;
}): Promise<{ group: PageGroup | null; missing: string[] }> {
  if (refs.length === 0) return { group: null, missing: [] };
  const route = `repos/${repo}/${kind === 'pr' ? 'pulls' : 'issues'}/${number}`;
  const missing: string[] = [];
  const screens = new Map<string, Screen>();
  // a scenario short of a side has no card: one side alone would read as added or removed
  const broken = new Set<string>();
  let held = 0;
  let html: string;
  try {
    html = render(route);
  } catch (error) {
    // the screens still get their page
    return { group: null, missing: [`the description couldn't be read: ${(error as Error).message}`] };
  }
  for (const { name, side, id } of refs) {
    try {
      const url = sourceOf(html, id);
      if (!url) throw new Error('the description renders no picture of it');
      const bytes = await get(url);
      if (held + bytes.length > MAX_ALL) throw new Error('the page is full');
      const shown = shownGif(bytes);
      held += bytes.length;
      const screen = screens.get(name) ?? {
        name: words(name),
        motion: true,
        views: [{ size: 'phone', dark: true, boxes: [], changed: [] }],
      };
      screens.set(name, screen);
      // a side-by-side GIF holds both, so it is the screen's one picture
      if (side === 'before and after') screen.both = true;
      screen.views[0][side === 'before' ? 'before' : 'after'] = shown;
    } catch (error) {
      broken.add(name);
      missing.push(`${name} ${side}: ${(error as Error).message}`);
    }
  }
  const whole = [...screens].filter(([name]) => !broken.has(name)).map(([, screen]) => screen);
  return { group: whole.length ? { name: 'GIFs', screens: whole } : null, missing };
}
