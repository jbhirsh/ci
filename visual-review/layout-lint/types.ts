// What the layout lint (ci#250) measures and finds. Every number is CSS pixels on the screenshot
// (x and y from its top left); the capture turns a 4x screenshot into them.

export type Box = { x: number; y: number; w: number; h: number };

export type Rule =
  | 'centred'
  | 'aligned'
  | 'same-size'
  | 'same-edges'
  | 'same-gaps'
  | 'text-sizes'
  | 'tap-area'
  | 'on-screen'
  | 'matches-mock';

/** A deliberate difference an author marked in the code, `data-lint-ok="rule: reason"`. */
export type Ok = { rule: Rule; reason: string };

export type Item = {
  /** unique on the screen */
  id: string;
  /** what a person calls it: its text, aria-label, or tag */
  label: string;
  kind: 'text' | 'icon' | 'control' | 'image' | 'box';
  box: Box;
  /** the glyph's own pixels, when the item draws one (an icon, a number, a label) */
  ink?: Box | null;
  /** the whole box or row the item sits in: what "centred" means */
  container?: string;
  /** which ways the page means the item to be centred in its container (flex centring, text-align, a lone label in a button) */
  centres?: { x: boolean; y: boolean };
  /** items that should look alike share a group (same tag and class under the same parent) */
  group?: string;
  /** Its width comes from what is in it (a pill, an inline chip), so its width is not compared with its neighbours'. */
  hugs?: boolean;
  /** the element a column or stack of siblings hangs from */
  stack?: string;
  /** what the same item is called in the mock and the build, to pair them */
  key?: string;
  font?: { size: number; weight: number; family: string };
  /** how far the control answers a tap, for a control */
  tap?: Box;
  /** inside something that scrolls sideways, so it may run past the screen */
  scrolls?: boolean;
  ok?: Ok[];
};

export type Screen = { width: number; height: number; items: Item[] };

/** fix fails the run; deliberate is a marked exception; note is a heads-up that never fails. */
export type Severity = 'fix' | 'deliberate' | 'note';

export type Finding = {
  rule: Rule;
  severity: Severity;
  /** which picture it is about: the mock's own layout rules run too (the owner asked), default build */
  side?: 'mock' | 'build';
  /** the item the finding is about, and the other one when it compares two */
  item: string;
  other?: string;
  /** one plain sentence, no pixel widths */
  title: string;
  /** the measured numbers, for the lint's own output */
  measured: string;
  reason?: string;
};
