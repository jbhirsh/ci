import { describe, expect, it } from 'vitest';
import { blocks } from '../describe/describe.ts';
import { assetLink, BOT, outsideOwnBlocks, pageId, parsePage, parseRecord, recordLine } from './record.ts';
import type { Record as RecordLine } from './record.ts';

const RECORD: RecordLine = {
  sha: 'a'.repeat(40),
  fingerprint: '203b5d6e',
  format: 4,
  layout: '5c93130b',
  run: 45747339808,
  assets: ['3f493072-0000-1111-2222-333344445555', 'b46bca8f-0000-1111-2222-333344445555'],
};

describe('recordLine and parseRecord', () => {
  it('write and read the record at the start of the block', () => {
    const line = recordLine(RECORD);
    expect(line).toBe(
      `<!-- visual-review:upload sha=${'a'.repeat(40)} fingerprint=203b5d6e format=4 layout=5c93130b run=45747339808 assets=3f493072-0000-1111-2222-333344445555,b46bca8f-0000-1111-2222-333344445555 -->`,
    );
    const body = blocks.write('Goal.', BOT, `${line}\ntable`);
    expect(parseRecord(body)).toEqual(RECORD);
    expect(parseRecord(blocks.write('', BOT, recordLine({ ...RECORD, assets: [] })))).toEqual({
      ...RECORD,
      assets: [],
    });
  });

  it("reads none outside the block, nor one that isn't whole", () => {
    expect(parseRecord(recordLine(RECORD))).toBeNull();
    expect(parseRecord(blocks.write('', BOT, 'table'))).toBeNull();
    for (const bad of [
      recordLine({ ...RECORD, sha: 'abc' }),
      recordLine({ ...RECORD, assets: ['not-hex!'] }),
      recordLine(RECORD).replace(' run=', ' '),
      `x ${recordLine(RECORD)}`,
    ]) {
      expect(parseRecord(blocks.write('', BOT, bad))).toBeNull();
    }
  });

  it('links an asset by its id', () => {
    expect(assetLink('ab-12')).toBe('https://github.com/user-attachments/assets/ab-12');
  });
});

describe('outsideOwnBlocks', () => {
  it('takes the block out, empties the slots and trims the end', () => {
    const body = [
      'Goal.',
      '<!-- describe:visual-review:trips -->\nT\n<!-- /describe:visual-review:trips -->',
      '<!-- describe:visual-review -->\ntable\n<!-- /describe:visual-review -->',
      '',
    ].join('\n\n');
    expect(outsideOwnBlocks(body)).toBe(
      'Goal.\n\n<!-- describe:visual-review:trips --><!-- /describe:visual-review:trips -->',
    );
  });

  it("leaves another tool's blocks and a torn slot as they are", () => {
    const gif = '<!-- pr-gif:s -->\ng\n<!-- /pr-gif:s -->';
    expect(outsideOwnBlocks(gif)).toBe(gif);
    const torn = '<!-- describe:visual-review:trips -->\nauthor';
    expect(outsideOwnBlocks(torn)).toBe(torn);
  });
});

describe('parseRecord: only the block, and only real attachment ids', () => {
  it('reads the block, not a record line written above it', () => {
    const other = recordLine({ ...RECORD, run: 1 });
    const body = blocks.write(`Goal.\n\n${other}\n`, BOT, `${recordLine(RECORD)}\ntable`);
    expect(parseRecord(body)).toEqual(RECORD);
    expect(parseRecord(blocks.write(`${other}\n`, BOT, 'table'))).toBeNull();
  });

  it('refuses an id that is too short or starts with a dash, though it reads as hex', () => {
    for (const assets of [['abcdef1'], ['-abcdef12'], ['3f493072', 'abc']]) {
      expect(parseRecord(blocks.write('', BOT, recordLine({ ...RECORD, assets })))).toBeNull();
    }
    expect(parseRecord(blocks.write('', BOT, recordLine({ ...RECORD, assets: ['abcdef12'] })))).toEqual({
      ...RECORD,
      assets: ['abcdef12'],
    });
  });
});

describe('the page in a record', () => {
  it('is written after the pictures and read back, and a record without one stays as it was', () => {
    const page = pageId({ run: 7, artifact: 8, until: '2027-03-01' });
    expect(recordLine({ ...RECORD, assets: [], page })).toContain('assets= page=7.8.2027-03-01 -->');
    expect(parseRecord(blocks.write('', BOT, recordLine({ ...RECORD, page })))).toEqual({ ...RECORD, page });
    expect(parsePage(page)).toEqual({ run: 7, artifact: 8, until: '2027-03-01' });
    expect(parseRecord(blocks.write('', BOT, recordLine(RECORD)))).not.toHaveProperty('page');
  });
});

describe('a record line that is not whole', () => {
  const line = recordLine({ ...RECORD, page: '1.2.2027-03-01' });
  const read = (text: string) => parseRecord(blocks.write('', BOT, text));

  it('reads as none when a field is short, long, or not what it is written in', () => {
    expect(read(line)).not.toBeNull();
    for (const [from, to] of [
      [RECORD.sha, 'a'.repeat(39)],
      [RECORD.sha, 'g'.repeat(40)],
      ['fingerprint=203b5d6e', 'fingerprint=203b5d6'],
      ['fingerprint=203b5d6e', 'fingerprint=203b5d6g'],
      ['format=4', 'format='],
      ['format=4', 'format=12345'],
      ['format=4', 'format=x'],
      ['layout=5c93130b', 'layout=5c93130'],
      ['layout=5c93130b', 'layout=5c93130z'],
      ['run=45747339808', 'run='],
      ['run=45747339808', 'run=x'],
      ['page=1.2.2027-03-01', 'page=1.2.2027-3-01'],
      ['page=1.2.2027-03-01', 'page=x.2.2027-03-01'],
      ['page=1.2.2027-03-01', 'page=1.x.2027-03-01'],
      [' -->', ''],
      ['<!--', 'x <!--'],
      [' -->', ' --> x'],
    ]) {
      expect(read(line.replace(from, to))).toBeNull();
    }
  });

  it('reads as none when an asset is not an id', () => {
    for (const bad of ['abcdef1', 'a'.repeat(65), '-bcdef012', 'abcdefgh1', 'xbcdef012', '0123456789xyz']) {
      expect(read(recordLine({ ...RECORD, assets: [bad] }))).toBeNull();
    }
    expect(read(recordLine({ ...RECORD, assets: ['abcdef01', 'a'.repeat(64)] }))).not.toBeNull();
  });

  it('writes an asset as a link and a page as its three parts', () => {
    expect(assetLink('abc')).toBe('https://github.com/user-attachments/assets/abc');
    expect(pageId({ run: 1, artifact: 2, until: '2027-03-01' })).toBe('1.2.2027-03-01');
  });
});

describe("a record's page", () => {
  it('reads run and artifact ids of many digits', () => {
    const page = '51436870053.17706148282.2027-03-01';
    const line = recordLine({
      sha: 'a'.repeat(40),
      fingerprint: '00000000',
      format: 1,
      layout: '00000000',
      run: 1,
      assets: [],
      page,
    });
    expect(parseRecord(blocks.write('', BOT, line))?.page).toBe(page);
  });
});
