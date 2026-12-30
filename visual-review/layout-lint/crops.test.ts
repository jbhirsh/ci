// The crop gate's faults, one line each: a clean report has none, each kind of fault has its own line.
import { describe, expect, it } from 'vitest';
import { cropFaults, CUT_LIMIT, type CropReport } from './crops.ts';

const crop = (over = {}) => ({
  state: 's',
  name: 'Sort',
  side: 'mock',
  out: false,
  cut: 0,
  who: '',
  off: 0,
  wide: 0,
  piece: 0,
  ...over,
});

describe('cropFaults: centring and width', () => {
  it('passes a piece within the limit of the middle and a crop no wider than the limit', () => {
    expect(cropFaults({ crops: [crop({ off: 12, wide: 330 })], features: [] })).toEqual([]);
  });
  it('names a piece off the middle', () => {
    expect(cropFaults({ crops: [crop({ off: 13 })], features: [] })).toEqual([
      's: the crop of "Sort" (mock) has its piece 13px off the middle',
    ]);
  });
  it('allows a wide crop round a piece that is itself wide', () => {
    expect(cropFaults({ crops: [crop({ wide: 402, piece: 380 })], features: [] })).toEqual([]);
  });
  it('names a crop that is too wide', () => {
    expect(cropFaults({ crops: [crop({ wide: 483 })], features: [] })).toEqual([
      's: the crop of "Sort" (mock) is 483px wide: it takes in a neighbour\'s text',
    ]);
  });
});

describe('cropFaults: a report from an older format', () => {
  it('names a crop with no centring, width or piece measure rather than passing it', () => {
    const old: CropReport['crops'][number] = { ...crop() };
    delete old.off;
    delete old.wide;
    delete old.piece;
    expect(cropFaults({ crops: [old], features: [] })).toEqual([
      's: the crop of "Sort" (mock) was not measured for centring and width: the report is from an older format',
    ]);
  });
  it.each(['off', 'wide', 'piece'] as const)('names a crop missing only its %s measure', (key) => {
    const old: CropReport['crops'][number] = { ...crop() };
    Reflect.deleteProperty(old, key);
    expect(cropFaults({ crops: [old], features: [] })).toHaveLength(1);
  });
  it('passes a crop measured in the current format', () => {
    expect(cropFaults({ crops: [crop()], features: [] })).toEqual([]);
  });
});

describe('cropFaults', () => {
  it('has none for crops that are whole and cut nothing past the margin', () => {
    expect(cropFaults({ crops: [crop(), crop({ cut: CUT_LIMIT, who: 'mock' })], features: [] })).toEqual([]);
  });
  it('names a crop that runs past its picture', () => {
    expect(cropFaults({ crops: [crop({ out: true })], features: [] })).toEqual([
      's: the crop of "Sort" (mock) runs past its picture',
    ]);
  });
  it('names a crop that cuts a neighbour by more than the margin', () => {
    expect(cropFaults({ crops: [crop({ cut: CUT_LIMIT + 1, who: 'build' })], features: [] })).toEqual([
      's: the crop of "Sort" (mock) cuts a neighbouring control by 6px on the build',
    ]);
  });
  it('names an outline that runs past its picture', () => {
    expect(cropFaults({ crops: [], features: [{ state: 's', side: 'build' }] })).toEqual([
      's: an outline on the build runs past its picture',
    ]);
  });
  it('names a feature found on one side only, and none when both or neither find it', () => {
    expect(cropFaults({ crops: [], features: [], missing: [{ state: 's', side: 'mock' }] })).toEqual([
      's: the feature is not found in the mock: its selector matches nothing there',
    ]);
    expect(cropFaults({ crops: [], features: [], missing: [] })).toEqual([]);
  });
});
