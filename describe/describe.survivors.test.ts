import { describe as group, expect, it } from 'vitest';
import {
  blocks,
  parseUpload,
  partMarker,
  SECTION,
  uploadMarker,
  withSections,
} from './describe.ts';

const BOT = 'jbhirsh';
const A = 'a'.repeat(40);
const ASSET = 'https://github.com/user-attachments/assets/0123abcd-0000-1111-2222-333344445555';
const COMMIT = `https://github.com/o/r/commit/${A}`;

const upload = (section: string, body?: string) =>
  parseUpload(
    {
      id: 1,
      node_id: 'N1',
      user: { login: BOT },
      body: body ?? `${uploadMarker('visual-review', A)}\nPictures.\n\n${SECTION}\n${section}`,
    },
    BOT,
  );

group('the markers a section may hold', () => {
  it('names a refused key as a bot', () => {
    expect(() => blocks.markers('a b')).toThrow(
      'describe: a bot named "a b" can\'t mark its block in a description; rename it',
    );
  });

  it.each([
    `x ${partMarker('head')}\nT`,
    `${partMarker('head')} y\nT`,
    `${partMarker('head')}\nT\n  ${partMarker('big:a')}\nU`,
    `${partMarker('xscreen:a')}\nT`,
    `${partMarker('head')}\n${partMarker('big:a b')}`,
  ])('is refused for %j, which is no part line', (section) => {
    expect(upload(section)).toBeNull();
  });

  it('takes a part line with spaces after it', () => {
    expect(upload(`${partMarker('head')}  \nT`)).not.toBeNull();
    expect(upload(`${partMarker('big:a')}\t\nT`)).not.toBeNull();
  });

  it('wants an upload marker at the start of the comment', () => {
    const body = `Pictures. ${uploadMarker('visual-review', A)}\n\n${SECTION}\nT`;
    expect(upload('', body)).toBeNull();
    expect(upload('', `\n${uploadMarker('visual-review', A)}\n\n${SECTION}\nT`)).toBeNull();
    expect(upload('', `${uploadMarker('visual-review', A)}\n\n${SECTION}\nT`)).not.toBeNull();
  });
});

group('the links a section may hold', () => {
  it('takes attachments and commits, whole', () => {
    expect(upload(`![x](${ASSET}) [c](${COMMIT})`)).not.toBeNull();
  });

  it.each([
    `see https://evil.example/?u=${ASSET}`,
    `see https://evil.example/?u=${COMMIT}`,
    `![x](${ASSET}/more)`,
    `[c](${COMMIT}/files)`,
    `[c](${COMMIT}x)`,
    '[x](javascript:alert)',
    '[x](/relative/path)',
    'see http://evil.example/x',
    `see http://github.com/o/r/commit/${A}`,
  ])('refuses %j', (section) => {
    expect(upload(section)).toBeNull();
  });
});

group('slots around other markers', () => {
  const section = [partMarker('head'), 'HEAD', '', partMarker('screen:trips'), 'T'].join('\n');
  it('does not fill a slot around the start of another tool block', () => {
    const body = [
      '<!-- describe:visual-review:trips -->',
      '<!-- pr-gif:scenario -->',
      '<!-- /describe:visual-review:trips -->',
    ].join('\n');
    const out = withSections(body, new Map([['visual-review', { section }]]));
    expect(out.startsWith(`${body}\n`)).toBe(true);
    expect(out.split('T')).toHaveLength(2);
  });

  it('fills a slot around nothing of any tool', () => {
    const body = '<!-- describe:visual-review:trips -->\n<!-- /describe:visual-review:trips -->';
    const out = withSections(body, new Map([['visual-review', { section }]]));
    expect(out.startsWith('<!-- describe:visual-review:trips -->\nT\n')).toBe(true);
  });
});
