// The copy lint (ci#317, step 9): what the words on a screen say, read from the items the capture
// already measured. It is a short list of exact words that grows by a line when a case is found,
// never a fuzzy match. A single clear verb (Save, Delete, Done) passes. Nothing in `rules.ts` calls
// it until the step that enables it, so no screen is judged by it yet.

import type { Finding, Item, Ok, Screen } from './types.ts';

/** Labels that say nothing about what happens: a person has to read the page to learn what the button does. */
export const VAGUE_LABELS: readonly string[] = [
  'submit',
  'click here',
  'click',
  'here',
  'tap here',
];

/** The most words a button's label may have before it reads as a sentence. */
export const LABEL_WORDS_MAX = 4;
/** A control taller than this is a card or a row, which holds a title and more than a label. */
const CARD_HEIGHT = 64;

/** British spellings the project does not use (it is American English), with the American one. */
export const AMERICAN: Readonly<Record<string, string>> = {
  colour: 'color',
  colours: 'colors',
  coloured: 'colored',
  favourite: 'favorite',
  favourites: 'favorites',
  centre: 'center',
  centres: 'centers',
  centred: 'centered',
  behaviour: 'behavior',
  neighbour: 'neighbor',
  neighbours: 'neighbors',
  organise: 'organize',
  organised: 'organized',
  organising: 'organizing',
  recognise: 'recognize',
  realise: 'realize',
  customise: 'customize',
  personalise: 'personalize',
  minimise: 'minimize',
  maximise: 'maximize',
  summarise: 'summarize',
  analyse: 'analyze',
  grey: 'gray',
  licence: 'license',
  catalogue: 'catalog',
  programme: 'program',
  theatre: 'theater',
  travelling: 'traveling',
  travelled: 'traveled',
  honour: 'honor',
  labour: 'labor',
  defence: 'defense',
  whilst: 'while',
  amongst: 'among',
  learnt: 'learned',
};

/** Words that make a message an error: it says something did not work. */
const ERROR_WORD =
  /\b(error|failed|failure|couldn['’]t|could not|can['’]t|cannot|unable|something went wrong|didn['’]t work|not found)\b/i;
/** Words that give the next step: what to do about it. */
const NEXT_STEP =
  /\b(try|again|retry|check|reload|refresh|sign in|log in|contact|tap|press|click|use|enter|choose|select|add|go back|back to|return|open|visit|wait|later|fix)\b/i;

/** The words an item shows: its label is `"the words"` in quotes, and an icon or a picture has no words. */
const said = (item: Item): string => /^"(.*)"$/s.exec(item.label)?.[1] ?? '';

/** The words of a text: a lone symbol (a close mark, a dot between two parts) is not one. */
const words = (text: string): string[] =>
  text
    .trim()
    .split(/\s+/)
    .filter((w) => /[\p{L}\p{N}]/u.test(w));
const plain = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();

function finding(
  item: Item,
  title: string,
  measured: string,
  severity: 'fix' | 'warning' = 'fix',
): Finding {
  const ok: Ok | undefined = item.ok?.find((o) => o.rule === 'copy');
  return {
    rule: 'copy',
    severity: ok ? 'deliberate' : severity,
    item: item.id,
    title,
    measured,
    reason: ok?.reason,
  };
}

/** A control with a label that says nothing about what it does. */
function vague(items: Item[]): Finding[] {
  return items
    .filter((i) => i.kind === 'control' && !i.field && VAGUE_LABELS.includes(plain(said(i))))
    .map((i) =>
      finding(
        i,
        `"${said(i)}" does not say what it does`,
        `use a verb for the action, such as Save or Send`,
      ),
    );
}

/** Yes and No as the only two choices in a box: each says nothing without the question. */
function yesNo(items: Item[]): Finding[] {
  const byBox = new Map<string, Item[]>();
  for (const i of items) {
    if (i.kind !== 'control' || i.field || !i.container) continue;
    byBox.set(i.container, [...(byBox.get(i.container) ?? []), i]);
  }
  return [...byBox.values()]
    .filter(
      (box) =>
        box.length === 2 &&
        box
          .map((i) => plain(said(i)))
          .sort()
          .join() === 'no,yes',
    )
    .flatMap((box) =>
      box.map((i) =>
        finding(
          i,
          `"${said(i)}" is one of two choices that only say yes or no`,
          'name the action on each button, such as Delete and Keep',
        ),
      ),
    );
}

/** A button whose label is a sentence: more than four words. A warning, as a card's title is a name that cannot be shortened. */
function sentences(items: Item[]): Finding[] {
  return items
    .filter(
      (i) =>
        i.kind === 'control' &&
        !i.field &&
        i.box.h <= CARD_HEIGHT &&
        words(i.shown ?? '').length > LABEL_WORDS_MAX,
    )
    .map((i) =>
      finding(
        i,
        `"${i.shown}" is a sentence on a button`,
        `${words(i.shown ?? '').length} words (over ${LABEL_WORDS_MAX}): a button names its action in a few words`,
        // a game's or a place's own name on a card is not a label to shorten, so this one says it and never fails
        'warning',
      ),
    );
}

/** A British spelling in any text a person reads. */
function british(items: Item[]): Finding[] {
  return items
    .filter((i) => !i.field)
    .flatMap((i) => {
      const hit = words(said(i))
        .map((w) => w.toLowerCase().replace(/[^\p{L}]/gu, ''))
        .find((w) => Object.hasOwn(AMERICAN, w));
      return hit
        ? [
            finding(
              i,
              `"${hit}" is a British spelling`,
              `write "${AMERICAN[hit]}": the app is American English`,
            ),
          ]
        : [];
    });
}

/** An error message (inside an alert) that says what went wrong and never what to do about it. */
function noNextStep(items: Item[]): Finding[] {
  return items
    .filter((i) => i.alert && ERROR_WORD.test(said(i)) && !NEXT_STEP.test(said(i)))
    .map((i) =>
      finding(
        i,
        `"${said(i)}" gives no next step`,
        'say what to do now, such as "Check your connection and try again"',
      ),
    );
}

/** The copy findings for a screen. */
export function copyFindings(screen: Screen): Finding[] {
  return [
    ...vague(screen.items),
    ...yesNo(screen.items),
    ...sentences(screen.items),
    ...british(screen.items),
    ...noNextStep(screen.items),
  ];
}
