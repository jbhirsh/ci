# Design guidelines

Read this when you make a mockup or change how something looks, in any repo that uses
jbhirsh/ci. It is not loaded in every session: `claude-rules/CLAUDE.md` points here.

The test for every screen: it is beautiful because it is simple, and a first-time user knows
what to do without a label explaining it. The owner's own words shaped this (ci#211).

## 1. Simple

- **One thing stands out.** It is obvious what to look at or tap first (the game, the Save
  button, the card to swipe). Other controls can be there, but quieter or one tap away. Test:
  squint at the screen; one thing should still stand out.
- **Remove before adding.** Every element earns its place; if nothing breaks without it, cut
  it.
- **Few styles.** At most 3 text sizes in view, 2 weights, one accent colour. Variety comes
  from space and scale, not extra decoration.
- **Progressive detail.** Show the summary first; put the rest behind a tap (a sheet, a fold,
  a detail page).

## 2. Intuitive

- **Familiar patterns.** Lists scroll, tabs switch views, sheets slide up, back goes back. Do
  not invent a gesture when a standard one fits.
- **The right control for the job.** Use the control people already know for the action: a date
  picker for a date, a switch for on or off, a stepper for a count, a segmented control for a
  few choices, a menu for a longer list. Never a plain text field where a purpose-built control
  exists.
- **Icons support words.** Use a familiar icon (search, add, close, share, delete) with a label
  where space allows. Buttons look pressable and nothing interactive hides as plain text.
- **Words name the result.** "Save game", not "Submit". Errors say what to do next.
- **Always a way back.** Every sheet and dialog closes; every destructive action asks once and
  can be undone where possible.
- **Feedback within a blink.** A pressed control changes at once; slow work shows a skeleton or
  progress, never a frozen screen.

## 3. Beautiful

- **Information first, then space.** Show what the person needs to know; never drop
  information to make a screen airy. Within that, keep spacing even on a 4px step, comfortable
  but not wasteful, and group related things closer than unrelated ones so borders are rarely
  needed. When it gets dense, tighten the spacing before removing the information.
- **One alignment.** Pick a left edge per screen and hold it; rows and cards share edges and
  baselines.
- **Type does the hierarchy.** A strong heading, a calm body, a quiet caption. Body text stays
  14 to 17px; lines stay under about 65 characters.
- **Colour that is chosen, not default.** Use colour freely when it is harmonious: a palette of
  a few related hues (an accent, a supporting colour, soft tints) that suits the app's subject.
  Keep meaning colours (success, warning, error) for state, and keep the main action's colour
  distinct. Neutrals lean toward the palette's hue, never flat grey. If a screen looks busy,
  fix the palette's harmony before taking colour away.
- **Soft depth.** One border or one soft shadow per surface, never both; no decorative
  gradients; corner radii from one small scale per app.
- **Real content.** Real game names, real trails, real songs and their art, never lorem ipsum.
  A beautiful empty state is part of the design.
- **Motion with purpose.** Short (150 to 250 ms) transitions that explain a change, such as a
  sheet rising; none that only decorate.

## 4. Layout checks

Run these on every mockup before showing it, and on every UI change in a review. They catch
what has gone wrong before.

- **Centred means centred.** Anything meant to be centred is measured against its container,
  not eyeballed. Text and icons are centred on both axes inside buttons and chips.
- **Shared edges.** Items in a column share a left edge; items in a row share a baseline or
  centre line. No element is a few pixels off its neighbours.
- **Matching siblings.** Buttons side by side share one height, and the same role gets the same
  size, padding and radius. A primary and a secondary action may differ in style, not in size.
- **One scale.** Spacing, radii and icon sizes come from a short list; no one-off values.
- **Text is never cut off.** No ellipsis on a title, name or anything the person needs to
  read. Let it wrap to more lines and give the row room. If a long value truly can't fit, show
  it in full somewhere one tap away. Check with the longest real title, not a short sample.
- **Check at both sizes.** Look at the phone and the desktop before showing anything; at the
  widest and narrowest text, nothing clips, wraps badly or collides.

## 5. Works for everyone

- **Phone first.** Design at 402px with 44px touch targets and the main action within a
  thumb's reach, then widen.
- **Tokens only.** Colours, radii and spacing come from the app's tokens; dark mode is designed
  on its own, not inverted.
- **Contrast and size.** AA contrast in both themes, text that scales, and never colour alone
  to carry meaning.

## 6. What every mockup shows

- Dark mode, shown on the phone by default.
- Laid out to compare, in a 2 by 2 grid: A and B in the first row, C and D in the second.
  Never one option's phone and desktop together, with the next option below, and never all
  four in one row, which squashes them. Each phone is 402px wide when the page has room. The
  page is often read with the Claude chat open beside it, a pane of about 640px: the grid
  stays 2 by 2 there, never stacks into one column, and each phone is scaled down
  proportionally (all of it, text included, by one scale) to fit its half.
- The desktop grid (the same 2 by 2, at the desktop width) goes in the fold with the light and
  other views, not in the lead.
- For each option (A to D): its name, a short description, why it was made, and its pros and cons,
  written above its own picture in the grid, so everything about an option is in one place.
  Never a separate full write-up per option beside a second block of pictures.
- Which option you recommend, and why.
- Each state the change touches: normal, empty, loading, error.
- A measured check, run by the author before the page is shown: open the review page at the
  full width and again at 640px (the chat pane), and measure, not eyeball. At 640px the grid
  is still 2 by 2. In each phone, anything meant to be centred has equal space on both sides
  (within 1px); buttons side by side share one height; a button is no wider than its label
  needs unless it is the one full-width main action; nothing runs past the screen's edge or
  scrolls sideways; no text is cut off. A touch target is at least 44px (measured at 402px,
  before any scaling), but the visible control stays small: a 24px icon or a compact button
  with invisible padding around it, never a 44px-tall slab. Fix and measure again until it
  holds; the reviewer agent repeats the measurement.
- Desktop, light and other views in a fold, not in the lead.

## Per-app notes

Where an app's own `CLAUDE.md` or tokens say otherwise, the app wins.

- **BoardGames:** Apple-style neutrals, blue accent, Playfair Display headings, box art on a
  light matte. Tokens in `src/index.css`.
- **fog-and-frontier:** Hanken Grotesk headings, Inter body, deep-navy primary, red-orange
  secondary, map-first.
- **sift:** iOS system colours (green keep, red remove, orange skip), 8 to 20 pt radii,
  swipe-card gestures. Tokens in `src/theme/index.ts`.
