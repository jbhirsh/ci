// What the layout lint (ci#250) measures and finds. Numbers are screenshot CSS pixels from the top
// left; capture converts from 4x.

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
  | 'native-tick'
  | 'line-length'
  | 'early-wrap'
  | 'body-size'
  | 'field-size'
  | 'drop-width'
  | 'pill-words'
  | 'gap-scale'
  | 'gutter'
  | 'motion'
  | 'row-align'
  | 'wrapped-button'
  | 'wrapped-text'
  | 'icon-text'
  | 'text-column'
  | 'dead-band'
  | 'thumb-zone';

/** A deliberate difference an author marked in the code, `data-lint-ok="rule: reason"`. */
export type Ok = { rule: Rule; reason: string };

export type Item = {
  /** unique on the screen */
  id: string;
  /** the places it sits in, nearest first: a `data-lint-name`, an aria-label, or the heading before a container */
  area?: string[];
  /** the page's own names for where the item sits: from the nearest `data-lint-top` down to the nearest `data-lint-name` */
  component?: string[];
  /**
   * the unnamed semantic component (dialog, menu, toolbar...) the item sits in. It has no aria-label, labelling
   * element, caption, legend or heading
   */
  unnamed?: string;
  /** the item sits inside a component the page marks `data-lint-top` */
  inTop?: boolean;
  /** drawn by an svg. A dial or chart is laid out by the page; a map tile or photo is a layer */
  svg?: boolean;
  /** the item grows to fill its flex row, so its width is what its siblings (a count badge, say) leave */
  fills?: boolean;
  /** a switch or slider knob's track: insets follow its state, so padding doesn't judge it */
  travel?: boolean;
  /** what a person calls it: its text, aria-label, or tag */
  label: string;
  kind: 'text' | 'icon' | 'control' | 'image' | 'box';
  box: Box;
  /** the glyph's own pixels, when the item draws one (an icon, a number, a label) */
  ink?: Box | null;
  /** the whole box or row the item sits in: what "centred" means */
  container?: string;
  /** ways the page means the item to be centred: flex centring, text-align, a lone label in a button */
  centres?: { x: boolean; y: boolean };
  /** items that should look alike share a group (same tag and class under the same parent) */
  group?: string;
  /** Content sizes its width (a pill, an inline chip), so widths aren't compared with neighbors'. */
  hugs?: boolean;
  /** the chosen one of its kind (current tab, selected option, pressed toggle), which may stand out by weight */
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
  /** a control's own words' box: its fill hides their ink, so the room round them is read from this */
  wordsBox?: Box;
  font?: { size: number; weight: number; family: string; spacing?: number };
  /** its words are a heading (h1 to h6, or role heading) or inside one */
  heading?: boolean;
  /** the words a control shows on screen (not its aria-label), for the copy lint */
  shown?: string;
  /** how many characters its longest line holds, for prose of 60 or more (the line length rule) */
  chars?: number;
  /** for wrapped words, unused room by the small piece: between them past the row gap, plus after a link */
  slack?: number;
  /** Words with a small piece beside them and a link to their right in the row (citation): no line-length limit. */
  upToPiece?: boolean;
  /** a field's or switch's border or fill, whichever stands out more, against the plain color behind (WCAG 1.4.11) */
  edge?: { fg: string; bg: string; ratio: number; what: 'border' | 'fill' };
  /** a ticked checkbox whose tick the browser draws, not the app */
  nativeTick?: boolean;
  /** the text size of a field a person types or picks text in (input, select, text area, editable box) */
  typeSize?: number;
  /** a drop-down wider than it needs: how wide it is, and how wide its contents and button are */
  drop?: { width: number; need: number };
  /** a text box drawn as a coloured pill whose words are not centred */
  pillAside?: boolean;
  /** drawn inline in running text (display: inline), whose gap to its neighbours is a space, not a spacing choice */
  inline?: boolean;
  /** in a sentence that is left out, as the screen's end cuts it */
  ofCutText?: boolean;
  /** placed by coordinates (position absolute or fixed), so where it sits is not a spacing choice */
  positioned?: boolean;
  /** positioned to cover its relative parent exactly, so it takes that parent's place in the flow */
  overlaid?: boolean;
  /**
   * sibling room along 'x' (row) or 'y' (column) is layout-spread free space (space-between, auto margin), not a
   * choice
   */
  spread?: 'x' | 'y';
  /** the containing element's id: items sharing one are siblings, their gap a spacing choice */
  parent?: string;
  /** its own words are centred in their box (text-align: center) */
  wordsCentred?: boolean;
  /** the room a line of its flex-wrap row fills: content box start and width */
  line?: { x: number; w: number };
  /** inside an alert (role alert or alertdialog), which is where an error message sits */
  alert?: boolean;
  /** words set in capitals (a small section label), which a heading may be smaller than lines under */
  upper?: boolean;
  /** fixed, or stuck at an edge of its screen or scrolling box (not scrolled when fixed) */
  pinned?: 'top' | 'bottom' | 'left' | 'right';
  /** of five points on it, how many are covered (3 or more: not judged, only reported) */
  buried?: number;
  /** In a floating layer (a menu or popover), which is drawn over other things by design. */
  floating?: boolean;
  /** The raised layers it is in, nearest first: a menu's list is over the menu's pieces by design too. */
  layers?: string[];
  /** The id of the item this one sits inside (an emphasised word in a heading). */
  nested?: string;
  /** an icon's drawing: its viewBox and shapes, to tell one icon from another */
  shape?: string;
  /** how it is painted, as the browser computes it: colours are `rgb(a)` text, a missing fill or border is '' */
  style?: { color: string; bg: string; border: string; radius: number };
  /** a box as tall as its contents (not stretched or sized), so room above and below words is padding */
  fits?: boolean;
  /** a box's own fill, border and corners, for the padding check */
  paint?: { bg: string; border: string; radius: number };
  /** an input, select or text area, or a box holding one: a field to type or pick in */
  field?: boolean;
  /** a control in a grid of rows and columns (a keypad): its size over the squares it spans */
  square?: { w: number; h: number };
  /** a control that holds only a small picture, no words: an icon button */
  iconOnly?: boolean;
  /** how far the control answers a tap, for a control */
  tap?: Box;
  /** a switched-off control letting taps through (locked chip): no tap, so no tap area to judge */
  untappable?: boolean;
  /** a control stacking icon and words: ink covers both, and the icon's drawing shifts its middle */
  mixed?: boolean;
  /** a control with an icon beside its words: their capital baseline and height, for the icon's middle */
  words?: Box;
  /** an icon beside words in a centred row outside any control: where those words' capitals stand */
  beside?: Box;
  /** a control whose ::before or ::after draws words (a count beside its icon): words the lint cannot measure */
  pseudoWords?: boolean;
  /** how many lines its words run over, if over one: wrapped controls are taller than one-line neighbors by design */
  lines?: number;
  /** its words are wider (or taller) than the box that holds them, and the box cuts them off */
  clipped?: boolean;
  /** part of it lies outside a box that hides what overflows it (overflow: hidden) */
  cut?: boolean;
  /** the contrast ratio of its text against what it is drawn on, when that is one plain colour */
  contrast?: number;
  /** text colour, plain colour behind, and fade (1 is full strength), for the page's colour picker */
  contrastData?: { fg: string; bg: string; fade: number };
  /** inside something that scrolls sideways, so it may run past the screen */
  scrolls?: boolean;
  /** inside a list that scrolls up and down, so it runs under a bar laid over the list's end */
  scrollsUnder?: boolean;
  /** An icon's wrapper that also holds words: the icon and those words are one label. */
  labelBox?: Box;
  /** partly out of a list or the screen, or a box with rows left out: only visible ink shows */
  cutByScroll?: boolean;
  /** cut by a box that scrolls sideways: how far across the part in view starts, and its width */
  inView?: { from: number; w: number };
  /** Under a pinned bar only where the page is scrolled now: scrolling gets it out. */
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

/** A declared transition or animation, read before the lint calms it: duration and element position. */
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
  /** the same page measured with no condition (live.ts): what's already there isn't the condition's */
  before?: Screen;
};

/** The phone screen as a whole, for the spacing rules (ci#399). Boxes are page coordinates, like an item's. */
type View = {
  /** on a screen cut to its mock or build: the items and features before the cut */
  whole?: Pick<Screen, 'items' | 'features'>;
  /** the first screen: where it starts on the page, and its height */
  top: number;
  height: number;
  /** the page scrolls up and down */
  scrolls: boolean;
  /** the top edge of a bar pinned to the bottom, where one is */
  bar?: number;
  /** a dialog or sheet is open */
  popup: boolean;
  /** something on it is still loading (aria-busy) */
  loading: boolean;
  /** everything drawn outside pinned bottom bars: words, controls, pictures, tinted and bordered boxes */
  content: (Box & {
    /** a picture (img, video, canvas or iframe) */
    draw?: boolean;
  })[];
};

export type Screen = {
  width: number;
  /** absent for one component, which has no screen to fill */
  view?: View;
  height: number;
  items: Item[];
  /** the source screen's width, for a component part: phone and pointer rules go by it */
  viewport?: number;
  /** every `data-lint-name` and `data-lint-key` the page carries, for the rule that holds names short */
  names?: string[];
  /** how many components the page marks `data-lint-top` (the ones under review) */
  tops?: number;
  /** the page marks components under review (`data-lint-top`): only what is inside them is judged */
  marked?: boolean;
  /**
   * the screen regions of the feature under review (`data-lint-feature` or manifest selectors), for "Where the
   * feature is"
   */
  features?: { name: string; box: Box }[];
  /** what axe-core found on the page (the real-browser accessibility scan, ci#317) */
  axe?: AxeHit[];
  /** the lengths of the transitions and animations the page declares (ci#317, step 7) */
  motion?: MotionHit[];
  /** the bars pinned to the bottom edge, and whether each one reserves the home indicator's space */
  bars?: { box: Box; clear: boolean }[];
};

/** A fix fails the lint; a warning is only said; a deliberate difference is an owner-approved override. */
type Severity = 'fix' | 'warning' | 'deliberate';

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

/** A step to reach a state before capturing it. */
export type Step =
  | { click: string }
  | { fill: [string, string] }
  | { press: string }
  | { wait: string }
  | { goto: string }
  | { scroll: number }
  /** A slice of a tall page: scrolled there with its sticky bars put in their own place (see UNSTICK). */
  | { slice: number }
  /** A script run in the page: for a step that only applies when something is there (nothing to click otherwise). */
  | { run: string };
