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
  | 'padded'
  | 'between-neighbours'
  | 'icon-size'
  | 'big-control'
  | 'label-field'
  | 'alike'
  | 'placed-alike'
  | 'text-clipped'
  | 'hidden-part'
  | 'buried'
  | 'contrast'
  | 'overlapping'
  | 'matches-mock'
  | 'mock-edit'
  | 'long-name'
  | 'components'
  | 'axe'
  | 'safearea'
  | 'stress'
  | 'copy'
  | 'edge-contrast'
  | 'line-length'
  | 'early-wrap'
  | 'body-size'
  | 'gap-scale'
  | 'gutter'
  | 'motion'
  | 'row-align'
  | 'wrapped-button'
  | 'wrapped-text'
  | 'icon-text'
  | 'text-column';

/** A deliberate difference an author marked in the code, `data-lint-ok="rule: reason"`. */
export type Ok = { rule: Rule; reason: string };

export type Item = {
  /** unique on the screen */
  id: string;
  /** the places it sits in, nearest first: a `data-lint-name`, an aria-label, or the heading before a container */
  area?: string[];
  /** the page's own names for where the item sits: from the nearest `data-lint-top` down to the nearest `data-lint-name` */
  component?: string[];
  /** the kind of semantic component (dialog, menu, toolbar...) this item sits in that has no name: aria-label, a labelling element, a caption, legend or heading */
  unnamed?: string;
  /** the item sits inside a component the page marks `data-lint-top` */
  inTop?: boolean;
  /** drawn by an svg: a dial or a chart is laid out by the page, where a map tile or a photo is a layer */
  svg?: boolean;
  /** the item grows to fill its flex row, so its width is what its siblings (a count badge, say) leave */
  fills?: boolean;
  /** a track the control's knob travels along (inside a switch or slider): the knob's insets follow its state, so padding does not judge it */
  travel?: boolean;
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
  /** the chosen one of its kind (the page's tab, a selected option, a pressed toggle), which may stand out by its weight */
  current?: boolean;
  /** the element a column or stack of siblings hangs from */
  stack?: string;
  /** what the same item is called in the mock and the build, to pair them */
  key?: string;
  /** the author named it with `data-lint-key`, so it is counted and paired even when it is only plumbing */
  explicit?: boolean;
  /** where its first line's capital letters start and its last line's baseline is (page y), for the padding check */
  caps?: { top: number; base: number };
  /** the width of its own words, for text that sits in a block wider than they are */
  wordsW?: number;
  /** the box of its own words, when the control holds other things beside them */
  textBox?: Box;
  /** the box its own words take, for a control: its painted fill hides the words' ink, so the room round them is read from this */
  wordsBox?: Box;
  font?: { size: number; weight: number; family: string; spacing?: number };
  /** its words are a heading (h1 to h6, or role heading) or inside one */
  heading?: boolean;
  /** the words a control shows on screen (not its aria-label), for the copy lint */
  shown?: string;
  /** how many characters its longest line holds, for prose of 60 or more (the line length rule) */
  chars?: number;
  /** for wrapped words, the room they and the small piece beside them leave unused: between the two past the row's own gap and, where the piece is a link, after it or past a capped row */
  slack?: number;
  /** Words with a small piece beside them and a link to their right in the same row (a citation): not held to the line length. */
  upToPiece?: boolean;
  /** what sets a field or a switch apart from what is round it: its border or its fill, whichever stands out more, against the plain colour behind it (WCAG 1.4.11) */
  edge?: { fg: string; bg: string; ratio: number; what: 'border' | 'fill' };
  /** drawn inline in running text (display: inline), whose gap to its neighbours is a space, not a spacing choice */
  inline?: boolean;
  /** placed by coordinates (position absolute or fixed), so where it sits is not a spacing choice */
  positioned?: boolean;
  /** the room between it and its siblings along 'x' (a row) or 'y' (a column) is free space the layout spreads (space-between, an auto margin), not a spacing choice */
  spread?: 'x' | 'y';
  /** the id of the element it sits in: items sharing one are siblings, and the gap between them is a spacing choice */
  parent?: string;
  /** its own words are centred in their box (text-align: center) */
  wordsCentred?: boolean;
  /** the room a line of its wrapping row (a flex-wrap parent) fills: where the content box starts and how wide it is */
  line?: { x: number; w: number };
  /** inside an alert (role alert or alertdialog), which is where an error message sits */
  alert?: boolean;
  /** its words are set in capitals (a small section label), which a heading may be smaller than the lines under it */
  upper?: boolean;
  /** fixed or sticky to the top or the bottom of the screen: where it sits does not move with the content above it */
  pinned?: 'top' | 'bottom';
  /** how many of five points on it something else is drawn over (3 or more: it is not judged, only reported) */
  buried?: number;
  /** In a floating layer (a menu or popover), which is drawn over other things by design. */
  floating?: boolean;
  /** The raised layers it is in, the nearest first: a list opened in a menu is over the menu's pieces by design too. */
  layers?: string[];
  /** The id of the item this one sits inside (an emphasised word in a heading). */
  nested?: string;
  /** an icon's drawing: its viewBox and shapes, to tell one icon from another */
  shape?: string;
  /** how it is painted, as the browser computes it: colours are `rgb(a)` text, a missing fill or border is '' */
  style?: { color: string; bg: string; border: string; radius: number };
  /** a box is as tall as what is in it (not stretched or given a height), so its words' room above and below is its padding */
  fits?: boolean;
  /** a box's own fill, border and corners, for the padding check */
  paint?: { bg: string; border: string; radius: number };
  /** an input, a select or a text area (or a box that holds one): a field a person types or picks in */
  field?: boolean;
  /** a control that holds only a small picture, no words: an icon button */
  iconOnly?: boolean;
  /** how far the control answers a tap, for a control */
  tap?: Box;
  /** a control switched off that lets taps through (a locked chip): it takes no tap, so it has no tap area to judge */
  untappable?: boolean;
  /** a control that stacks an icon and its words: the ink covers both, and the icon's own drawing moves its middle */
  mixed?: boolean;
  /** a control with an icon beside its own words: where their capitals stand, baseline to cap height, for the icon's middle */
  words?: Box;
  /** an icon beside words in a centred row outside any control: where those words' capitals stand */
  beside?: Box;
  /** a control whose ::before or ::after draws words (a count beside its icon): words the lint cannot measure */
  pseudoWords?: boolean;
  /** how many lines its own words run over, when more than one: a control whose words wrap is taller than its one-line neighbours by design */
  lines?: number;
  /** its words are wider (or taller) than the box that holds them, and the box cuts them off */
  clipped?: boolean;
  /** part of it lies outside a box that hides what overflows it (overflow: hidden) */
  cut?: boolean;
  /** the contrast ratio of its text against what it is drawn on, when that is one plain colour */
  contrast?: number;
  /** the text's own colour, the plain colour behind it, and how faded it is (1 is full strength), for the page's colour picker */
  contrastData?: { fg: string; bg: string; fade: number };
  /** inside something that scrolls sideways, so it may run past the screen */
  scrolls?: boolean;
  /** inside a list that scrolls up and down, so it runs under a bar laid over the list's end */
  scrollsUnder?: boolean;
  /** An icon's wrapper that also holds words: the icon and those words are one label. */
  labelBox?: Box;
  /** inside a list that scrolls up and down, with part of its box scrolled out of the list's view (under a bar, or past an edge): its ink in the picture is only the part that shows */
  cutByScroll?: boolean;
  /** Under a bar stuck to the screen only where the page is scrolled now: scrolling gets it out. */
  underBar?: boolean;
  /** A box for several lines of typing, or one holding such a box. */
  multiline?: boolean;
  ok?: Ok[];
};

/** One element axe-core found a rule broken on, with where it sits (page coordinates, like an item's box). */
export type AxeHit = {
  rule: string;
  /** the WCAG criteria it belongs to ("1.4.3"); none for a best-practice rule */
  wcag: string[];
  help: string;
  target: string;
  box: Box;
};

/** A transition or animation the page declares, read before the lint calms it: how long it runs, and where its element sits. */
export type MotionHit = {
  target: string;
  /** "transition of opacity", "animation spin" */
  what: string;
  ms: number;
  box: Box;
};

/** A screen measured under a harder condition (text at 200%, a 320px width, WCAG 1.4.12 spacing). */
export type Stress = {
  condition: string;
  build: Screen;
  mock?: Screen;
  /** the same page measured as it stands, with no condition (a live page's, live.ts): what is so there already is not the condition's */
  before?: Screen;
};

export type Screen = {
  width: number;
  height: number;
  items: Item[];
  /** the width of the screen this one was cut from, when it is a part (a component): the rules about the phone and the pointer are judged by that */
  viewport?: number;
  /** every `data-lint-name` and `data-lint-key` the page carries, for the rule that holds names short */
  names?: string[];
  /** how many components the page marks `data-lint-top` (the ones under review) */
  tops?: number;
  /** the page marks components under review (`data-lint-top`): only what is inside them is judged */
  marked?: boolean;
  /** the regions of the screen that belong to the feature under review (`data-lint-feature`, or the manifest's selectors), for the page's "Where the feature is" */
  features?: { name: string; box: Box }[];
  /** what axe-core found on the page (the real-browser accessibility scan, ci#317) */
  axe?: AxeHit[];
  /** the lengths of the transitions and animations the page declares (ci#317, step 7) */
  motion?: MotionHit[];
  /** the bars pinned to the bottom edge, and whether each one reserves the home indicator's space */
  bars?: { box: Box; clear: boolean }[];
};

/** A fix fails the lint; a warning is only said (it never fails); a deliberate difference is an override the owner must have approved. */
export type Severity = 'fix' | 'warning' | 'deliberate';

/** The way a built item differs from its mock, for the page's one-line-each list. */
export type Dir =
  | 'lower'
  | 'higher'
  | 'left'
  | 'right'
  | 'wider'
  | 'narrower'
  | 'taller'
  | 'shorter'
  | 'bigger'
  | 'smaller'
  | 'bolder'
  | 'lighter'
  | 'font'
  | 'color'
  | 'spacing'
  | 'shape'
  | 'fill'
  | 'border'
  | 'rounder'
  | 'squarer';
export type Part = {
  dir: Dir;
  label: string;
  /** the amount, shown on hover */
  amount: string;
  /** the check it is a failure of, when it is not a mock difference */
  check?: string;
};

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
  /** a mock-and-build difference: what is missing or extra, or each way the item differs */
  drift?: 'missing' | 'extra' | 'differs';
  /** the name the page shows for the item, with no sentence around it */
  name?: string;
  /** where a piece of main that the mock lacks stands in main, which is where the pictures show it */
  at?: Box;
  parts?: Part[];
  area?: string[];
  /** what the item is, to name a group of them */
  look?: { kind: Item['kind']; bold: boolean };
  /** for a contrast finding: what the page needs to offer colours */
  contrast?: { fg: string; bg: string; fade: number; ratio: number; need: number; sample: string };
};
