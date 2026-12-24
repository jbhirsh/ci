// Each crop's box, computed once at page write (ci#250). Running `REGION` (page-client.ts) in-page
// took 20ms a crop: 10s loads for 12 states, loaded 80 times by the lint. The same text runs here,
// so boxes match, read via `reg` per side.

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
 * Sides an item's crop is cut for at open (page-client.ts's `layout`): one picture's own, both for
 * two-picture pieces, else one.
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
        for (const side of sidesOf(it)) reg[side] = find(st, it, side === 'both' ? undefined : side, 0);
        it.reg = reg;
      }
  return states;
}
