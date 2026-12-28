import { beforeEach, describe, expect, it, vi } from 'vitest';
import { blocks } from './changes.ts';
import { GLYPHS, RISE, SPACE, UNITS } from './glyphs.ts';

// Loaded afresh for each test, or Stryker would miss changes to its constants.
let GREEN: (typeof import('./counts.ts'))['GREEN'];
let hashOf: (typeof import('./counts.ts'))['hashOf'];
let images: (typeof import('./counts.ts'))['images'];
let indexText: (typeof import('./counts.ts'))['indexText'];
let isLink: (typeof import('./counts.ts'))['isLink'];
let pairText: (typeof import('./counts.ts'))['pairText'];
let picture: (typeof import('./counts.ts'))['picture'];
let RED: (typeof import('./counts.ts'))['RED'];
let readIndex: (typeof import('./counts.ts'))['readIndex'];
let readLeft: (typeof import('./counts.ts'))['readLeft'];
let indexWithLeft: (typeof import('./counts.ts'))['indexWithLeft'];
let SIZES: (typeof import('./counts.ts'))['SIZES'];
let svg: (typeof import('./counts.ts'))['svg'];
let WIDE: (typeof import('./counts.ts'))['WIDE'];
beforeEach(async () => {
  vi.resetModules();
  ({
    GREEN,
    hashOf,
    images,
    indexText,
    isLink,
    pairText,
    picture,
    RED,
    readIndex,
    readLeft,
    indexWithLeft,
    SIZES,
    svg,
    WIDE,
  } = await import('./counts.ts'));
});

const LINK = 'https://github.com/user-attachments/assets/0123abcd-0000-1111-2222-333344445555';
const LINK2 = 'https://github.com/user-attachments/assets/abcdef01-2222-3333-4444-555566667777';

describe('svg', () => {
  it('is the pair in green and red, drawn as shapes and not text, on a transparent background', () => {
    const out = svg(81, 37, SIZES[0]);
    expect(out.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
    expect(out.endsWith('</svg>')).toBe(true);
    expect(out.match(/fill="#3d874d"/g)).toHaveLength(3);
    expect(out.match(/fill="#b6605d"/g)).toHaveLength(3);
    expect(GREEN).toBe('#3d874d');
    expect(RED).toBe('#b6605d');
    expect(out).not.toContain('<text');
    expect(out).not.toContain('<rect');
    expect(out).not.toContain('font');
  });

  it('is as wide as its glyphs and as high as a digit plus its lift, at each size', () => {
    for (const look of SIZES) {
      const k = look.size / UNITS;
      const advance =
        ['+', '8', '1'].reduce((n, c) => n + GLYPHS[c].advance, 0) +
        SPACE +
        ['−', '3', '7'].reduce((n, c) => n + GLYPHS[c].advance, 0);
      const width = Math.ceil(advance * k);
      const height = Math.ceil(RISE * k) + look.lift;
      expect(svg(81, 37, look)).toContain(`width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"`);
    }
  });

  it('lifts the 12px image 1px and not the 14px one', () => {
    expect(SIZES.map((s) => [s.size, s.lift])).toEqual([
      [12, 1],
      [14, 0],
    ]);
    expect(svg(1, 1, SIZES[0])).toContain('translate(0 9) scale(0.012)');
    expect(svg(1, 1, SIZES[1])).toContain('translate(0 11) scale(0.014)');
  });

  it('draws a pair with nothing in it: +0 −0', () => {
    expect(svg(0, 0, SIZES[0]).match(/<path/g)).toHaveLength(4);
  });
});

describe('images', () => {
  it('gives both sizes, named by their content hash and size alone', () => {
    const [small, large] = images(81, 37);
    expect(small.size).toBe(12);
    expect(large.size).toBe(14);
    expect(small.sha).toBe(hashOf(small.svg));
    expect(small.file).toBe(`${small.sha}-12.svg`);
    expect(large.file).toBe(`${large.sha}-14.svg`);
    expect(small.sha).not.toBe(large.sha);
  });

  it('gives the same pair the same hashes, and another pair others', () => {
    expect(images(1, 2)[0].sha).toBe(images(1, 2)[0].sha);
    expect(images(1, 2)[0].sha).not.toBe(images(2, 1)[0].sha);
  });
});

describe('picture', () => {
  it('shows the larger image from 768px up and the smaller otherwise, with the plain pair as alt text', () => {
    expect(WIDE).toBe(768);
    expect(picture(81, 37, { small: LINK, large: LINK2 })).toBe(
      `<picture><source media="(min-width: 768px)" srcset="${LINK2}"><img src="${LINK}" alt="+81 −37"></picture>`,
    );
    expect(pairText(81, 37)).toBe('+81 −37');
  });
});

describe('isLink', () => {
  it("accepts GitHub's attachment form and nothing else", () => {
    expect(isLink(LINK)).toBe(true);
    for (const bad of [
      `${LINK}?x=1`,
      `${LINK}"`,
      `${LINK} `,
      'http://github.com/user-attachments/assets/0123abcd-0000-1111-2222-333344445555',
      'https://github.com.evil.example/user-attachments/assets/0123abcd-0000-1111-2222-333344445555',
      'https://github.com/user-attachments/assets/ZZZZ',
      '',
    ]) {
      expect(isLink(bad)).toBe(false);
    }
  });
});

describe('the index', () => {
  const SHA = 'a'.repeat(64);
  const SHA2 = 'b'.repeat(64);
  const SHA3 = 'c'.repeat(64);

  it('is one hidden comment of hash=id entries, and reads back what it wrote', () => {
    const links = new Map([
      [SHA, LINK],
      [SHA2, LINK2],
    ]);
    const text = indexText(links);
    expect(text.startsWith('<!-- ')).toBe(true);
    expect(text.endsWith(' -->')).toBe(true);
    expect(readIndex(blocks.write('', 'index', text))).toEqual(links);
    expect(indexText(new Map())).toBe('');
  });

  it('carries the mark of pairs left after its entries, read back only inside the index block', () => {
    const links = new Map([[SHA, LINK]]);
    const text = indexWithLeft(links, 14);
    expect(text).toBe(`${indexText(links)}\n<!-- left=14 -->`);
    expect(readLeft(blocks.write('', 'index', text))).toBe(14);
    expect(readIndex(blocks.write('', 'index', text))).toEqual(links);
    expect(indexWithLeft(links, 0)).toBe(indexText(links));
    expect(indexWithLeft(new Map(), 3)).toBe('<!-- left=3 -->');
    expect(indexWithLeft(new Map(), 0)).toBe('');
    // Outside the block, malformed, zero or too large: no mark.
    expect(readLeft('<!-- left=14 -->')).toBe(0);
    expect(readLeft(blocks.write('', 'staging', '<!-- left=14 -->'))).toBe(0);
    for (const bad of ['left=14', '<!-- left=0 -->', '<!-- left=-1 -->', '<!-- left=1234567 -->'])
      expect(readLeft(blocks.write('', 'index', bad))).toBe(0);
  });

  it('reads only the index block and the staging block', () => {
    const outside = `<!-- ${SHA}=0123abcd-0000-1111-2222-333344445555 -->\n![${SHA}](${LINK})`;
    expect(readIndex(outside).size).toBe(0);
    const staging = blocks.write('', 'staging', `![${SHA}](${LINK})`);
    expect(readIndex(staging)).toEqual(new Map([[SHA, LINK]]));
  });

  it('keeps no entry whose link is not an attachment link', () => {
    const bad = `<!-- ${SHA}=not-an-id ${SHA2}=0123abcd-0000-1111-2222-33334444555 -->`;
    expect(readIndex(blocks.write('', 'index', bad)).size).toBe(0);
    const staged = blocks.write('', 'staging', `![${SHA}](https://example.com/x.svg)`);
    expect(readIndex(staged).size).toBe(0);
    const elsewhere = blocks.write('', 'staging', `![${SHA}](https://github.com/a/b/x.svg)`);
    expect(readIndex(elsewhere).size).toBe(0);
  });

  it('reads only inside the blocks, beside entries outside them', () => {
    const outside = `<!-- ${SHA3}=0123abcd-0000-1111-2222-333344445555 -->\n![${SHA3}](${LINK})`;
    const body = blocks.write(
      blocks.write(outside, 'index', indexText(new Map([[SHA, LINK]]))),
      'staging',
      `![${SHA2}](${LINK2})`,
    );
    expect(readIndex(body)).toEqual(
      new Map([
        [SHA, LINK],
        [SHA2, LINK2],
      ]),
    );
  });

  it('writes its entries in hash order, whatever order they came in', () => {
    const id = (link: string) => link.slice(link.lastIndexOf('/') + 1);
    const text = indexText(
      new Map([
        [SHA3, LINK],
        [SHA2, LINK2],
        [SHA, LINK],
      ]),
    );
    expect(text).toBe(`<!-- ${SHA}=${id(LINK)} ${SHA2}=${id(LINK2)} ${SHA3}=${id(LINK)} -->`);
  });

  it('does not take the index for a marker of another tool', () => {
    expect(indexText(new Map([[SHA, LINK]]))).not.toMatch(/<!-- \/?[a-z][a-z0-9-]*:[^\s<>]+ -->/);
  });
});

describe('the index, read and written', () => {
  const id = (n: number) => `${String(n).repeat(8)}-1111-1111-1111-${String(n).repeat(12)}`;
  const sha = (c: string) => c.repeat(64);

  it('writes its entries in hash order, however they came', () => {
    const links = new Map([
      [sha('b'), `https://github.com/user-attachments/assets/${id(2)}`],
      [sha('a'), `https://github.com/user-attachments/assets/${id(1)}`],
      [sha('c'), `https://github.com/user-attachments/assets/${id(3)}`],
    ]);
    expect(indexText(links)).toBe(`<!-- ${sha('a')}=${id(1)} ${sha('b')}=${id(2)} ${sha('c')}=${id(3)} -->`);
  });

  it('reads the left mark only inside the index block', () => {
    const outside = `<!-- left=7 -->\n${blocks.write('', 'index', indexText(new Map()))}`;
    expect(readLeft(outside)).toBe(0);
    const inside = `<!-- left=7 -->\n${blocks.write('', 'index', '<!-- left=3 -->')}`;
    expect(readLeft(inside)).toBe(3);
  });

  it('reads an entry only with a whole link id, and only inside the index block', () => {
    const entry = `${sha('a')}=${id(1)}`;
    expect(readIndex(`<!-- ${entry} -->\n${blocks.write('', 'index', `<!-- ${sha('b')}=${id(2)} -->`)}`).size).toBe(1);
    expect(readIndex(blocks.write('', 'index', `<!-- ${sha('a')}=${id(1)}0 -->`)).size).toBe(0);
  });
});

describe('indexText order', () => {
  it('lists links in hash order, however they were given', () => {
    const shas = ['d', 'c', 'b', 'a', 'e'].map((c) => c.repeat(64));
    const link = (id: string) => `https://github.com/user-attachments/assets/${id}`;
    const text = (list: string[]) => indexText(new Map(list.map((sha, i) => [sha, link(String(i))])));
    const sorted = [...shas].sort();
    const out = text(shas);
    const positions = sorted.map((sha) => out.indexOf(sha));
    expect(positions).toEqual([...positions].sort((x, y) => x - y));
    expect(positions.every((p) => p >= 0)).toBe(true);
  });
});
