# Design guidelines

Read this when you make a mockup or change how something looks, in any repo that uses
jbhirsh/ci. It is not loaded in every session: `claude-rules/CLAUDE.md` points here.

The test for every screen is that it is beautiful because it is simple. A first-time user knows
what to do without a label explaining it. The owner's own words shaped this (ci#211).

## 1. Simple

- **One thing stands out.** It is obvious what to look at or tap first (the game, the Save
  button, the card to swipe). Other controls can be there, but quieter or one tap away. Test:
  squint at the screen; one thing should still stand out.
- **Remove before adding.** Every element earns its place; if nothing breaks without it, cut
  it.
- **Say it once.** A label, name or value is not repeated where it is already shown above or
  beside it. Two examples are a heading and a button saying the same thing, and a title
  repeated in a row's summary. Cut the second one.
- **Few styles.** At most 5 text sizes on a page (see "One type scale" below), 2 weights, one
  accent colour. Variety comes from space and scale, not extra decoration.
- **Progressive detail.** Show the summary first; put the rest behind a tap (a sheet, a fold, a
  detail page).

## 2. Intuitive

- **No explanation text.** If a screen needs a sentence or a hint to be understood, redesign
  it. Use a clearer control, icon, order or grouping, not more words. Test: a first-time user
  gets it with every help line, caption and tooltip removed.
- **One obvious next step.** Each screen has one most prominent action; everything else is
  quieter.
- **Labels are nouns or verbs only.** "Players", "Add game": no sentences.
- **State shows on the control itself**: a toggle's position, a filled chip, a check mark.
  Never add a line saying what is on.
- **Empty states are one icon and one action**, not a paragraph.
- **Errors sit beside what failed**, in a few words.
- **Familiar patterns.** Lists scroll, tabs switch views, sheets slide up, back goes back. Do
  not invent a gesture when a standard one fits.
- **The right control for the job.** Use the control people already know for the action:
  - a date picker for a date;
  - a switch for on or off;
  - a stepper for a count;
  - a segmented control for a few choices;
  - a menu for a longer list.

  Never a plain text field where a purpose-built control exists.

- **Icons support words.** Use a familiar icon (search, add, close, share, delete) with a label
  where space allows. Buttons look pressable and nothing interactive hides as plain text.
- **Words name the result.** "Save game", not "Submit". Errors say what to do next.
- **Always a way back.** Every sheet and dialog closes; every destructive action asks once and
  can be undone where possible.
- **Feedback within a blink.** A pressed control changes at once; slow work shows a skeleton or
  progress, never a frozen screen.

## 3. Beautiful

- **Information first, then space.** Show what the person needs to know; never drop information
  to make a screen airy. Within that, keep spacing even on a 4px step, comfortable but not
  wasteful. Group related things closer than unrelated ones, so borders are rarely needed. When
  it gets dense, tighten the spacing before removing the information.
- **One alignment.** Pick a left edge per screen and hold it; rows and cards share edges and
  baselines.
- **A phone's text fields are 16px or more.** iPhone zooms the page into a smaller one when it
  is tapped.
- **A drop-down is as wide as what is in it, or as its button.** A box to type in stretches, so it
  counts only its words.
- **A coloured pill to type in centres its words.** It reads as a badge.
- **Type does the hierarchy.** A strong heading, a calm body, a quiet caption. Body text stays
  14 to 17px, in lines under about 65 characters. A rule line may run longer, up to its citation
  link at the row's right edge.
- **Colour that is chosen, not default.** Use colour freely when it is harmonious: a palette of
  a few related hues that suits the app's subject. Take an accent, a supporting colour and soft
  tints. Keep meaning colours (success, warning, error) for state, and keep the main action's
  colour distinct. Neutrals lean toward the palette's hue, never flat grey.
  - If a screen looks busy, fix the palette's harmony before taking colour away.
- **Soft depth.** One border or one soft shadow per surface, never both. No decorative
  gradients. Corner radii come from one small scale per app.
- **Real content.** Real game names, real trails, real songs and their art, never lorem ipsum.
  A beautiful empty state is part of the design.
- **Motion with purpose.** Short (150 to 250 ms) transitions that explain a change, such as a
  sheet rising; none that only decorate.

## 4. Patterns the owner likes

Reuse these before inventing a new way. They come from jbhirsh/ci#211's thread, and the box art
and keyword redesigns in BoardGames. Apple-like: beautiful, simple, intuitive, smooth.

- **The look is Apple-like.** Calm, soft and smooth: generous but even spacing, restrained
  colour from the app's tokens, gentle motion. Review pages, findings pages and other tooling
  are held to it too. They use the app's own tokens and style, and are not utilitarian.
- **Minimal text, icons over words.** An icon with a short label; a notice is one short line; a
  check or step is one line each.
- **Rows that open sheets.** A settings-style list, such as BoardGames' box art form (option
  B). Each row shows its label and current value, and a tap opens a sheet to change it. No
  inline forms stacked on the screen.
- **Chips in labelled groups.** A set of tags or keywords is chips under a small group label.
  They sit in aligned equal columns, not one long wrapped run. Use it wherever such a set
  appears in the app, so it looks the same everywhere.
- **One type scale.** A heading, a body and a caption, plus up to two more steps from the app's
  one scale. BoardGames' is 12, 14, 16, 22 and 30px. Big display type is a step of that scale,
  never an off-scale size. At most 5 sizes on a page; at exactly 5, flag it (a phone may want
  4).
- **Small look, big target.** A visible control is small (24 to 32px) with an invisible 44px
  tap area, never a 44px slab.
- **A mockup of anything GitHub renders** shows exactly how GitHub renders it, in its Markdown
  limits, not fancy HTML. That covers an issue, a Plan comment, a PR description and a bot
  comment. No labels that state the obvious ("phone", "light").
- **Same thing, same look.** One component looks and measures the same on every screen and for
  every item. Examples are a badge, a chip, a row and a score pad's frame.

## 5. Layout checks

Run these on every mockup before showing it, and on every UI change in a review. They catch
what has gone wrong before.

- **Centred means centred.** Anything meant to be centred is measured against its container,
  not eyeballed. Text and icons are centred on both axes inside buttons and chips.
- **Shared edges.** Items in a column share a left edge; items in a row share a baseline or
  centre line. No element is a few pixels off its neighbours.
- **Matching siblings.** Buttons side by side share one height, and the same role gets the same
  size, padding and radius. A primary and a secondary action may differ in style, not in size.
- **One scale.** Spacing, radii and icon sizes come from a short list; no one-off values.
- **Text is never cut off.** No ellipsis on a title, name or anything the person needs to read.
  Let it wrap to more lines and give the row room. If a long value truly can't fit, show it in
  full somewhere one tap away. Check with the longest real title, not a short sample.
- **Check at both sizes.** Look at the phone and the desktop before showing anything. At the
  widest and narrowest text, nothing clips, wraps badly or collides.

## 6. Works for everyone

- **Phone first.** Design at 402px with 44px touch targets and the main action within a thumb's
  reach, then widen.
- **Tokens only.** Colours, radii and spacing come from the app's tokens; dark mode is designed
  on its own, not inverted.
- **Contrast and size.** AA contrast in both themes, text that scales, and never colour alone
  to carry meaning.

## 7. What every mockup shows

- Dark mode, shown on the phone by default.
- **Built from the real screen, run locally.** Always build and run the app locally first.
  Capture the real screen, one screenshot for each screen the change touches, before mocking
  anything. The mockup is made from that capture or from the app's own components, labels and
  chrome (header, tabs, bars). Only the proposed change differs.
  - Never draw a page from memory. Never invent an element the app doesn't have, such as a
    bottom bar, tab, button or label.
  - The plan names the captures it started from. The reviewer agent compares every unchanged
    element with them and with the running app.

- Laid out to compare, in a 2 by 2 grid. A and B are in the first row, C and D in the second.
  Never put one option's phone and desktop together, with the next option below. Never put all
  four in one row, which squashes them. Each phone is 402px wide when the page has room. The
  page is often read with the Claude chat open beside it, a pane of about 640px.
  - There the grid stays 2 by 2 and never stacks into one column. Each phone is scaled down
    proportionally to fit its half: all of it, text included, by one scale.
- The desktop grid is the same 2 by 2, at the desktop width. It goes in the fold with the light
  and other views, not in the lead.
- For each option (A to D): its name, a short description, why it was made, and its pros and
  cons. Write them above its own picture in the grid, so everything about an option is in one
  place. Never a separate full write-up per option beside a second block of pictures.
- Which option you recommend, and why.
- **When the owner rejects every option, do not draw new ones blind.** Ask what specifically
  bothers them, and design against the answer. Offer a short numbered list of likely problems
  plus "something else":
  - alignment;
  - size;
  - an element that isn't in the app;
  - too much on screen;
  - the wrong emphasis.
- Each state the change touches: normal, empty, loading, error.
- A measured check, run by the author before the page is shown. Open the review page at the
  full width and again at 640px (the chat pane), and measure, not eyeball.
  - At 640px the grid is still 2 by 2.
  - In each phone, anything meant to be centred has equal space on both sides (within 1px).
  - Buttons side by side share one height.
  - A button is no wider than its label needs unless it is the one full-width main action.
  - Nothing runs past the screen's edge or scrolls sideways, and no text is cut off.
  - A touch target is at least 44px, measured at 402px before any scaling. The visible control
    stays small: a 24px icon or a compact button with invisible padding, never a 44px-tall
    slab.

  Fix and measure again until it holds; the reviewer agent repeats the measurement.

- **Alignment and use of space, measured on each phone at 402px before scaling.** Read each
  element's box in the browser and compare the numbers. A mockup that only looks right does not
  count:
  1. **One gutter.** Every element sits 16px from the left and right edges. Only a band that
     runs edge to edge ignores it, such as a divider or a header strip. All left edges in the
     phone come to at most 3 distinct values, so rows and cards line up. The three are the
     gutter, the gutter plus one indent, and an inner row's own padding.
  2. **One spacing scale.** Gaps are 4, 8, 12, 16 or 24px. Siblings in the same group have the
     same gap between them. A gap between groups is larger than inside a group.
  3. **No dead bands.** No more than 48px of nothing between two things, on the screen or
     inside a box. Words, controls, pictures and tinted boxes are things. Room under the last
     thing or above a tab bar doesn't count, nor does a box's own padding. A placeholder (a grey
     page, a dashed box) holds real content or is cut.
  4. **The main button doesn't float.** This is for a screen that fits without scrolling. When the
     main button is its last thing, at most 58px is empty under it. That is 24px above the bottom
     safe area (34px from the frame's edge). Pop-ups and loading screens are exempt.
  5. **Siblings match.** Controls of one role share height and width. Two to four buttons in a
     row take equal widths and span gutter to gutter. One button on its own is full width or a
     small centred one, as the screen's single main action decides. Heights come from three
     sizes only (28, 32, 44). The controls in one row all use the same one, never a near miss
     such as 28 next to 32.
  6. **Rows line up.** Items in a row share a centre line, with an icon and its label centred
     on each other. A column of values or counts shares one right edge and uses tabular
     numerals.
  7. **Options match.** In the 2 by 2 grid, the two phones in a row have the same frame height.
     Their tops and bottoms line up and nothing hangs off one. The frame's radius, border, top
     inset (44px) and bottom inset (34px) are the same on every phone and every page.
  8. **One type scale.** A heading, a body, a caption (more only from the scale in section 4),
     in two weights. Fix and measure again until each number holds; the reviewer agent repeats
     the measurement.
- Desktop, light and other views in a fold, not in the lead. On a review page every fold starts
  closed.
- **Motion is shown as a GIF** that steps through the taps one at a time. It has a visible
  pointer and a red ripple on each tap.
- **Zoom closes on a tap** on the picture: no +, - or X buttons.

## Per-app notes

Where an app's own `CLAUDE.md` or tokens say otherwise, the app wins.

- **BoardGames:** Apple-style neutrals, blue accent, Playfair Display headings, box art on a
  light matte. Tokens in `src/index.css`.
- **fog-and-frontier:** Hanken Grotesk headings, Inter body, deep-navy primary, red-orange
  secondary, map-first.
- **sift:** iOS system colours (green keep, red remove, orange skip), 8 to 20 pt radii,
  swipe-card gestures. Tokens in `src/theme/index.ts`.
