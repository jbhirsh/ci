---
name: Feature
about: A new feature or change.
---

## Goal

<!-- Bullets or a short list, not paragraphs, here and in every section below. No sub-label inside this section. Lead with one sentence, "make X so that Y", then the why as bullets. For a bug or issue, head this section "Problem" instead: what is wrong and why it matters. Not the approach. -->

## Acceptance criteria

<!-- What must be true when this is done: a checkbox list, each item checkable, ticked as it is met. -->

- [ ]

## Examples

<!-- Optional: a case that shows the goal or a criterion (an input and its result, a screen, a message). Delete this section if unused. -->

## Out of scope

<!-- What this deliberately does not do. Delete this section if unused. -->

## Coordinates with

<!-- Link each issue or PR, with a few words on how it interacts. -->

<!--
The plan is NOT written here, and not on the issue until the owner has approved it:

- Draft it in a local file, in the layout between the two marker lines.
- Have the reviewer agent read it, then show it to the owner in Claude (an artifact review
  page where you can).
- Once they approve, post it as one comment titled "Plan (current)", then edit "The plan, with
  its revisions, is in [the Plan comment](URL)" into this first section.
- Until then this first section says the plan is in review in Claude.
- The lines themselves and this text are not part of the plan.

Link wherever you can, in the body and the plan alike: issues and PRs (with a few words on
what they are or why), the comments a decision came from, source files (blob links), repos.

Put anything copied, run or read verbatim in a fenced code block with a language (sh, json,
text): commands, error and log messages, commit messages, config snippets, file trees. Names
and paths inside a sentence stay inline code.

----- copy from here -----

# Plan (current)

**Status:** draft

(Status, in step with the rules: draft while you write it; reviewed after the plan review;
in review in Claude when you show it to the owner; approved, and only then posted on the
issue; implemented when every acceptance criterion is ticked. Add the state in words, e.g.
"reviewed · decisions settled · in review in Claude".)

## In short

- What it does.
- What you do (the owner).
- What is undecided.
  - Sub-bullets for detail.

## How it works

1. One action a line.
   - Sub-bullets for detail.
   - A step that changes a screen holds its mockups right here, under it, never in a separate
     section: 2 to 4 options (A to D) in a 2 by 2 grid, each dark and on the phone, with a
     short description, why, pros and cons above its picture and a recommendation
     (DESIGN.md). The desktop grid and the light and other views go in a `<details>` fold.

## Decided

| Question | Decision | From |
|---|---|---|

## What could break

| Risk | What stops it |
|---|---|

## Rollout (your steps)

- [ ] A step the owner takes.

<details><summary>Details: the approach</summary>

- Bullets and sub-bullets, never dense paragraphs: the approach and why, files and modules,
  new settings and their defaults, the tests.

</details>

## Revisions (newest first)

| What changed | Why | Who suggested it |
|---|---|---|

(One row for each change, newest first, with no numbers. "What changed" opens with a short
bold title, e.g. "**Auto-merge allowed.**", then the change. Several changes made together
get a bold heading row, then one row for each change under it, each starting with "↳", so they
never run together in one cell. "Who suggested it" says who (the owner, a review agent, or
you) and states the question asked or the decision in plain words, never a bare quote: "You,
asked whether the sync may turn on auto-merge for its own PRs: yes". Quote them only when the
quote stands alone, and link the source comment. A clean review is a row too: "review: no
findings".)

----- copy to here -----
-->
