// Each crop's box, worked out once when the page is written (ci#250). The search for a crop that
// cuts no neighbour (`REGION`, page-client.ts) takes about 20ms a crop; run in the page it held
// every load up for 10 seconds on a page of 12 states, and the page's own lint loads it 80 times.
// The same text runs here, so the boxes are the ones the page would have found, and the page
// reads them off each item (`reg`), keyed by the side it is cut for (`both`, `mock`, `build`).

import { runInNewContext } from 'node:vm';
import { CROP, REGION } from './page-client.ts';
import type { Box } from './types.ts';

type Piece = { x: number; y: number; w: number; h: number };
type Item = { mock?: Piece; build?: Piece; reg?: Record<string, Piece> } & Record<string, unknown>;
/** A state as the page's data holds it: only what the crops are cut from. */
export type RegionState = {
  size: { mock?: [number, number]; build: [number, number] };
  pieces?: { mock?: Box[]; build?: Box[] };
  units: { items: Item[] }[];
} & Record<string, unknown>;

type RegionOf = (st: RegionState, it: Item, only?: string, minHigh?: number) => Piece;

let regionOf: RegionOf | undefined;
/** The page's own `regionOf`, from its text, with the page's constants. */
function search(): RegionOf {
  regionOf ??= runInNewContext(`${REGION}\nregionOf`, { ...CROP }) as RegionOf;
  return regionOf;
}

/**
 * The sides a page cuts an item's crop for as it opens (page-client.ts's `layout`): a piece on
 * one picture is cut for that one; a piece on both, for each; anything else, for both at once.
 */
export function sidesOf(it: Item): ('both' | 'mock' | 'build')[] {
  if (it.mock && it.build) return ['mock', 'build'];
  if (it.mock) return ['mock'];
  if (it.build) return ['build'];
  return ['both'];
}

/** Adds `reg` to every item of the states, in place, and returns them. */
export function withRegions<S extends RegionState>(states: S[]): S[] {
  const find = search();
  for (const st of states)
    for (const u of st.units)
      for (const it of u.items) {
        const reg: Record<string, Piece> = {};
        for (const side of sidesOf(it))
          reg[side] = find(st, it, side === 'both' ? undefined : side, 0);
        it.reg = reg;
      }
  return states;
}
