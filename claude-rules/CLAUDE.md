# Shared rules

These rules hold in jbhirsh/ci and in each app that uses its CI tooling. They live only in
jbhirsh/ci, in `claude-rules/CLAUDE.md`; change them there. Rules enforced by tooling aren't
repeated here.

## New features: ticket, plan, mockups, review, approval

Every new feature request, in this order. The plan is drafted and reviewed in Claude first, and
reaches the issue only once the owner approves it. Each step has a fixed name, "Step N · Name",
and the thread's checklist uses exactly these names (Mockups and Screens review only when a
screen changes; bug fixes and chores skip steps 1 to 7). Step 9, Code review, comes after step 10
in this file, under "Before opening a PR", because that is where its rules sit.
Hooks refuse the moves that skip a step, and each message names its step and the fix. Print the
checklist with `node <ci clone>/claude-rules/flow.ts checklist jbhirsh/<repo> <issue>`
(`--screens` adds the two screen steps, `--bugfix` lists steps 9 to 13), and record the owner's
explicit approval with `flow.ts approve jbhirsh/<repo> <issue> --message <id of their message>`.

- **Step 1 · Ticket.** Open a GitHub issue in this repo (none is needed when an open one covers the
  request).
  - The body holds only:
    - a first section: Goal for a feature, Problem for a bug, with no sub-label inside it
      (a Goal is one "make X so that Y" sentence, then the why as bullets; a Problem is what
      is wrong and why it matters);
    - Acceptance criteria, as a checkbox list (`- [ ]`);
    - Examples and Out of scope, where they help;
    - Coordinates with (linking related issues).
  - The body never holds the approach.
  - Link wherever you can, in the body, the Plan comment and Revisions alike: issues and
    PRs (with a few words on what they are or why), the comments a decision came from,
    source files (blob links) and repos.
  - Put anything copied, run or read verbatim in a fenced code block with a language (`sh`,
    `json`, `text`), in the body and the Plan comment alike: commands, error and log
    messages, commit messages, config snippets, file trees. Names and paths inside a
    sentence stay inline code.
  - Once the Plan comment exists (step 7), edit "The plan, with its revisions, is in
    [the Plan comment](URL)" into that first section. Until then the first section says the
    plan is in review in Claude.
  - An existing issue whose body holds the approach, or that has no Plan comment:
    - Move the approach into a Plan comment.
    - Rewrite the body as the Goal (Problem for a bug), Acceptance criteria (checkboxes) and
      Out of scope: old Problem becomes Goal; old What to add and Scope become criteria and
      out of scope.
    - Add a Revisions row ("**Restructured.** Approach moved from the body into this plan").
    - Don't paste the old body anywhere (GitHub keeps its edit history).
    - The owner asked for this structure: edit the body without asking.
- **Step 2 · Draft plan.** Draft the plan in a local file, not on the issue and not yet shown to the owner.
  - It uses the layout of `.github/ISSUE_TEMPLATE/feature.md` in jbhirsh/ci (Status, In
    short, How it works, Decided, What could break, Rollout, Details, Revisions). Keep its
    Status line in step with these steps.
  - Write for a reader who only reads the top:
    - the top stands alone and lines are short;
    - bullets, numbered steps, checkbox lists and tables beat paragraphs, in the issue body
      (Goal, Examples, Out of scope, Coordinates too) as much as here.
  - Link and fence as the ticket step says.
  - Revisions: a heading row for each batch of changes, then one row for each change under
    it (start the row with "↳"), newest batch first, with no numbers.
    - "What changed" opens with a short bold title, then the change.
    - The last column says who (the owner, a review agent, or you) and states the question
      asked or the decision in plain words, never a bare quote ("You, asked whether X:
      yes"); quote them only when the quote stands alone, and link the source.
- **Step 3 · Mockups,** only for a plan that changes a screen (a new or changed screen, page, or state
  of one). Read `DESIGN.md` first (below).
  - First run the app locally and capture the real screens the change touches; build the
    mockups from those captures or the app's own components, never an invented page.
  - Build them locally, as live HTML files from the app's own styles and components (a
    throwaway build, never committed). They belong inside the plan step or feature they
    show, next to its text, never in a separate mockups section.
  - Give 2 to 4 options (A to D), each as DESIGN.md's "What every mockup shows" says: dark, a
    short description, why, pros and cons, and your recommendation. Lay them out to compare,
    in a 2 by 2 grid (A and B, then C and D) on the phone, at 402px where there is room and
    scaled down evenly, never stacked, in a narrow pane such as the chat panel. Each
    option's name, description, why and pros and cons sit above its own picture, never in a separate
    write-up elsewhere. The desktop grid and the light and other views go in a fold
    (`<details>` on GitHub).
  - Before the review, measure the page at full width and at 640px, the chat pane
    (DESIGN.md, "What every mockup shows": 2 by 2 kept, centring, button size, nothing
    off-screen) and fix what fails, as the reviewer agent measures it again.
  - Do not wait for CI for these. The app's own visual review still runs on the PR that
    builds the screen, and an app's mockup run (its `CLAUDE.md` gives the command, with
    `mockup_patch` and `mockup_issue`) is kept for when the exact CI rendering matters.
  - When the owner wants to click through the real app rather than a mockup, run it on her
    Mac (`LOCAL-REVIEW.md`, beside `DESIGN.md`).
  - `DESIGN.md` is in jbhirsh/ci's `claude-rules/`, beside these rules in the clone the
    session setup makes (`CONTRIBUTING.md`, "The shared Claude rules"). Without a clone,
    read it with `gh api repos/jbhirsh/ci/contents/claude-rules/DESIGN.md`.
- **Step 4 · Plan review,** before the owner sees anything. Spawn a reviewer agent on the draft and the
  mockup files, briefed with the issue, these rules and DESIGN.md but not your reasoning, so
  its read is independent.
  - It checks the plan, and each mockup: every unchanged element against the live app (it
    must exist there), and the screen as a whole, not just the changed part, and DESIGN.md's layout checks, measuring the grid, centring and
    button sizes at full width and 640px itself.
  - Record its findings only as Revisions rows, the ones you reject too, with the reason, and
    a clean review too ("review: no findings"): no separate comment for a review.
  - Fix what it finds.
- **Step 5 · Review page,** shown to the owner in Claude. Where you have the Artifact tool, publish the draft as a
  review page: the plan, with the mockups inline in their steps, so the owner can use the
  comment pointer on any line or any part of a mockup, and you can reply and edit in the same
  threads. Otherwise show the plan and mockups in the chat.
  - A change the owner asks for is made in the review page and logged as a Revisions row;
    reply in the thread saying what changed.
  - An owner's answer to a question is a Revisions row as well (the question and the
    decision).
- **Step 6 · Approval.** Wait for the owner's approval of the plan and its mockups before
  writing code.
- **Step 7 · Plan comment.** Only then post the plan as ONE comment on the issue, titled "Plan
  (current)", with Status "approved", edited in place afterwards so it always holds the
  latest approved plan.
  - The owner's approval on the review page is also the approval to post to the issue: post
    the Plan comment at once, without asking again.
  - Post it with an empty `<!-- pictures:<block> --><!-- /pictures:<block> -->` pair under
    each step that has mockups, then put the picked option's pictures in through the
    pictures route (`CONTRIBUTING.md`, "Pictures from a session": a plan's mockups), with the
    other views in a `<details>`.
  - Earlier plan and review comments on the issue: fold what is still true into the plan and
    note any decision one carried in a Revisions row; collapse one under a `Superseded` note
    that links the Plan comment (inside `<details>`, text unchanged, blank lines around its
    Markdown so tables still render) only when it holds something the plan lacks; never
    delete one (jbhirsh/ci#109 is the example).
  - A change after approval is made in Claude, shown to the owner, and copied into the
    comment only once they approve it.
- **Step 8 · Implement** against the approved plan, ticking each acceptance criterion as it is met.
  If the owner approves a change to the plan or its mockups, update the Plan comment as step
  7 says, add a Revisions row, and tell the user. A PR that is one of several leaves the
  issue open: tick what it meets, and set the Status to implemented when every criterion is
  ticked.
- **Step 10 · Screens review,** for a plan that changed a screen. Once the code is written and
  reviewed (step 9), and before the feature is called ready, publish a second Claude
  review page of the finished screens, with the Artifact tool, for the owner.
  - **Build the whole screen from the approved mockup**, not only its new parts: an element
    the mockup doesn't show is removed, or listed as a deviation with its reason.
  - Build and run the app locally and take screenshots of the finished screens: dark, the
    iPhone at 402px, in every state the approved mockups showed (normal, empty, loading,
    error). Capture the mockup the same way (402px, dark, its frame cropped off), so the pair
    is comparable. A screenshot is one screen, never a whole scrolling page: visual review fails
    a new or changed one taller than 2.4 times its width (ci#247).
  - Keep the approved mockups' images, for this: they are the picked option's pictures in the
    Plan comment (step 7), so a later session finds them there.
  - **Check every pair before the owner sees it.** Write each state's checklist (one entry
    for each element of the mockup: its box, and `match`, `deviation` or `extra` with a
    reason) and run the tool from the ci clone; `visual-review/mock-check/cli.ts`'s header
    says the file formats:

    ```sh
    node <ci clone>/visual-review/mock-check/cli.ts pairs.json
    ```

    - Fix what it fails, or list it openly as a deviation with its reason. A height gap over
      8px is never waived: redraw the mockup at the real screen's height, or fix the build.
    - Run the layout lint on each state first (it measures centring on the glyphs' ink,
      widths, edges, gaps, text sizes, tap areas and the screen edge, and holds the build to
      the mock), and put its `<state>-lint.json` in `pairs.json` as `lint`:

      ```sh
      node <ci clone>/visual-review/layout-lint/cli.ts lint --url <build url> --mock <mock url> --name <state> --out <dir>
      node <ci clone>/visual-review/layout-lint/cli.ts page <dir> --title "<screen>"
      ```

      A finding fails until it is fixed or marked `data-lint-ok="rule: reason"` in the code, and
      that mark is allowed only when the owner has approved that specific exception (quote their
      approval in the reason); the review page lists every override as a warning for them. Five
      text sizes is the most a screen may use, and exactly five is a warning (a phone reads
      best with four).
      A group of pieces is named on the review page from the nearest `data-lint-name="…"`, aria-label or
      short heading before it: put `data-lint-name` on the container of a repeated piece (a chip grid)
      to give it a better name. Put the same `data-lint-key="name"` on the same piece in the mock and in the build (a switch's
      track and thumb, say): the lint pairs those by name, whatever their tags, and reports one that
      is in only one of them. A piece with no name is plumbing and is not compared.
      A `data-lint-name` or `data-lint-key` over 30 characters is a warning on the page: keep names short.
      A mock starts from main's own page, never a drawn one: `cli.ts snapshot --url <main's running app>
--out mock.html` freezes its html in the state under review, and only the feature is edited
      in it. Name main's running address as the state's `main` in `states.json` (a state with a
      mock and no `main` is refused): the lint holds the mock to main everywhere outside the
      feature's regions, and a difference there fails as an edit the mock must undo. The feature's
      selectors must match in the mock and in the build, or the page is refused. Everything the feature adds
      to the app's html, against main's (each control and text by role and name, hidden menus
      included, read from the DOM of every state that names a `main`), must appear in some state's
      measured items: `cli.ts run` (or `cli.ts coverage states.json`) fails `coverage: "<name>" is
new in the build … add a state that opens it`, and `page` is refused until none is left. A
      name no screen can show goes in the manifest's `coverageNotShown` with its reason. Build the mock and
      the build with semantic html (roles, aria-labels, headings): the page's component names come
      from them, and a piece with no name fails the lint. Whoever owns the mock or the build fixes
      what the lint finds there, and an owner's comment on the page that no rule caught is a rule to
      add (`round`), not only a fix.
      Mark each region of the feature under review `data-lint-feature="name"` (or give the state `feature: [css selectors]` in `states.json`) so the page can outline where it is.
      A mock of one component (a panel, a sheet) names it: `scope` in the build and `mockScope` in the mock are
      css selectors, and both pictures are cut to that component; a mock much smaller than its build with
      no scope fails. For more than one state, list them in a `states.json` and run the three passes (every
      mock, every build, each against its build, with items missing or extra counted as drift)
      with `cli.ts run states.json`; `--only <state>` runs one again and `--watch` runs a state
      again as its local files change. `--views phone` runs the phone screens first: fix them, run
      them again, and publish the phone page (`page <dir> --views phone`) while the desktop screens
      (`--views desktop`) are still being built. `page` writes the page only when the passes it feeds are
      clean and current.
      The account is capped at 200 artifact publishes a day, so publish a review page once
      for each round of the owner's feedback: while she comments, change and publish nothing;
      when she presses Done, run `cli.ts round <dir> --comments comments.json --threads <n>`
      (each comment classified as an existing rule's miss, a new rule, or not a rule), fix
      everything, run again and publish once. A hook on the Artifact tool holds a second
      publish in the same round and logs every publish to
      `/mnt/project-files/logs/artifact-publishes.log`.
      `page` writes the review page (`<dir>/index.html`) and then lints that page itself at
      402px and 1470px, printing the result (any other artifact, a plan page too, is linted the same way
      with `cli.ts check-page <file>` before it is published, and the hook holds one that was not, an edit by replaced text (`edit_version`) included: change the file, `check-page` it, publish it):
      publish it with the Artifact tool, its pictures as `files`, in place
      of a page of raw pixel diffs. The hook holds a page edited after that lint. The page's Done button
      needs the `db` and `comments` capabilities when published. `--mock` is one screen at
      phone size, never the 2 by 2 options page.

    - Then spawn a review agent, briefed with the mockup, the build screenshot and these
      rules but not your checklist, to list the elements itself and run the tool with its own
      checklist; its output goes on the page.

  - Show each approved mockup beside its finished screenshot, with the tool's diff, its
    output as it is, and the deviations, so the owner can comment on any part of it, as in
    step 5.
  - The feature is not ready until the owner has reviewed that page. Log what they ask to
    change as Revisions rows on the page, fix it, and show the page again.
  - Open the PR and own it through green CI as "After opening a PR" says; the PR links the
    review page in its Checklist, as `- [x] Screens review: <link>`, with an open
    `- [ ] **You:** Screens approved` box under it. The `Visual changes` status fails a PR that
    changes a screen until the owner ticks that box (jbhirsh/ci#223). **Never tick it
    yourself**, and never send a description with it ticked (the push hook refuses one): it
    says the owner looked at the screens. When the page is ready, tell the owner to tick it.
    A new push opens the box again, so the owner approves the head that merges.

Bug fixes and chores skip the ticket and the plan. Every PR still gets the review below.

## Before opening a PR

- **Describe the PR from the repo's own `.github/pull_request_template.md`**, which
  jbhirsh/ci's sync keeps equal to the shared template there. `gh pr create --body` doesn't
  apply the template: read it and fill it in. A bug fix renames Goal to
  Problem and Plan to Solution, as the template says. Write every section as bullets,
  numbered steps, checkboxes or a table, linking every issue, PR, comment and file it
  mentions, with a fenced code block for any command or message: a paragraph is two
  sentences at most. Findings from your own review
  before the PR go to the owner in the chat, never in the description. When you edit the
  description later, keep its empty marker pairs (`pr-changes:change`, `pr-changes:revisions`,
  `pr-gif`) and the `pr-changes:index` block: the tools fill only inside them, and a
  description rewritten without them gets no table.
- **Before every push, commit, then push on its own: the preflight checks it for you.** A
  hook runs it on every `git push` of the branch, and blocks the push with everything CI would
  fail, listed at once: commit messages, Prettier on the changed files, Semgrep (installed
  when missing; a note when it can't run), and the PR's description. A command that commits
  and pushes together is held: commit first.
  - It writes the description's generated parts (each change's title, commit and files, the
    Revisions frame for the new head) into the live description itself, so there is no order to
    get wrong. Run it by hand with `node <ci clone>/pr-template/describe.ts body.md` only to
    write a description before the PR exists.
  - What is left is words: the why under each change, and one Revisions row for each change
    this push makes (`pr-changes/revisions.ts`'s header has the grammar), in plain words and
    never a commit's subject. A rebase is a change too: say what it brought in. Edit the live
    description, then push again.
  - After the push, re-read the live description once: the `PR changes` run it starts turns
    the counts into pictures, and can write an older copy over a later edit; redo your rows
    if it did.
  - An agent you brief to push is told to push this way in its brief.
- **A bug someone can see gets a photo, before and after.** When the Problem's Example is
  something on a screen or in a rendered page (a blank card, a misplaced control, a
  description that shows plain text where pictures belong), the Example carries a picture of
  the bug as it is on `main`, and the Solution one of it fixed. Take them from the app's own
  visual review or a screenshot of the real page (for anything GitHub renders, GitHub's own
  page, signed out), never a sketch.
- **Claude attaches every picture**, in an issue or a PR alike:
  - through the app's own tools where they make it: visual review, PR GIFs, or
    `pictures/attach` from a CI run;
  - through the pictures route for one the session took itself: jbhirsh/ci `CONTRIBUTING.md`,
    "Pictures from a session", gives the commands, and the host PR to pass while
    `PICTURES_HOST_PR` is unset.
  - A picture is never left to the owner as a task, a file name or an apology, and a
    description never says one is missing or not attached. Where one truly can't be made, the
    description says in words what it shows, and nothing else.
- **A change that moves something needs a GIF**: a transition, a sheet or dialog opening or
  closing, a drag, swipe or scroll, a multi-step flow. Commit a GIF scenario for it where the
  repo's CONTRIBUTING says, so PR GIFs records it, and put an empty `pr-gif:<scenario>` marker
  pair under the change in the description for the GIFs to fill. Stills alone don't show motion.
  `Visual changes` holds a PR that adds a screen or sheet (a key the crawl finds only on its head)
  or motion without one, and one that adds a visual-coverage exception or handwritten scenario:
  the owner's ticked `No GIF needed: <reason>` or `New exceptions approved` box clears it, and
  you never tick either.
- **Step 9 · Code review: review the full diff first.** Once the local checks pass, spawn a code review agent on
  the diff, briefed with the issue (if any) and these rules rather than your conclusions,
  and fix what it finds. Then open the PR: review gates PR creation, rather than following
  it. The PR says `Closes #<issue>` when it finishes the issue, `Part of #<issue>` when it is
  one of several.

## After opening a PR

- **Step 11 · Open PR: you own every PR you open until it merges.** Open it as a draft. Subscribe to its activity
  right away, with the session's PR-activity subscription, and keep it subscribed.
  - Fix a failing check or a merge conflict as soon as it appears, without being told: push
    the fix, after writing that push's Revisions rows (above).
  - A conflict is fixed by rebasing your own branch onto `main` (never a merge commit) and
    force-pushing it, as for any rework of your own branch.
  - A failure that isn't the PR's own (a newly published audit advisory, say) is fixed in its
    own small PR first, or reported to the owner with the evidence, never left red.
- **Step 12 · Green: while a PR waits on CI or auto-merge, keep working.** Wait in the foreground (a long
  timeout), not by ending your turn, since an ended turn files the thread under "ready for
  review" and reads as needing the owner when it doesn't. End the turn when the PR has merged,
  or when something only the owner can do is left (a ready PR still waiting on its checks is
  not that).
- **Answer and resolve every review thread, yours to do.** The branch rule holds a merge while
  any thread is open, whoever wrote it (Claude Review, CodeQL, Semgrep, a person), and nothing
  else reads them for you.
  - List them after each push and before marking ready, from the ci clone (an inline bot
    comment may not reach the PR-activity subscription):

    ```sh
    node <ci clone>/pr-template/threads.ts list jbhirsh/<repo> <pr>
    ```

  - For each, fix it in your next batched push, or reply with why you won't (a false positive,
    or an expected finding such as CodeQL's "unpinned action" on a synced workflow), then
    resolve it once addressed:

    ```sh
    node <ci clone>/pr-template/threads.ts reply jbhirsh/<repo> <pr> <id> "Fixed in <sha>: <what>"
    node <ci clone>/pr-template/threads.ts resolve jbhirsh/<repo> <pr> <id>
    ```

  - Never allowlist or exclude a security finding to close its thread: fix the code, or explain.
  - A PR with an open thread isn't ready, and a hook refuses `gh api -X POST …/ccr/ready_for_review` until none is left, and the
    same holds for any other way of marking it ready.
    A Dependabot PR's threads are the owner's.

- **Step 13 · Ready: mark a PR ready for review yourself, once it has passed everything a
  draft runs.** No one else does it.
  1. Wait until every check on the draft has finished and passed, and it has no conflicts.
  2. Mark the PR ready with the session's ready-for-review call, without asking. Do not add a
     label: marking it ready starts the one Claude Review run for the PR (it skips a draft,
     [ci#228](https://github.com/jbhirsh/ci/issues/228)) and the checks that skip a draft (the
     eval, the GIFs).
  3. Stay on the PR and fix what they find; a fix push runs the review again. Read the result
     of a run by its id: the check's name is green on a skipped push too. Say nothing to the
     owner about it being ready until all of them have passed, and look at the checks again
     right before you say so.
  - The one exception is `Visual changes` on a PR that changes a screen: it passes only once
    the owner ticks the Checklist's "Screens approved" box. Mark the PR ready without it, say
    it is ready once everything else has passed, and that the screens are the owner's last
    step, with the link to the review page. The box and the `Screens review:` line are yours
    to add first, the box open: never leave `Visual changes` red for want of the box, and
    never tick it. A push opens it again: tell the owner when it needs a new tick.

## Issues

- **Issues are the source of truth.** Check `gh issue list` (and `gh issue view <n> --comments`,
  which shows the Plan comment, and the issues it references) before designing or
  implementing a feature: issues carry rationale the code doesn't.

## Talking to the owner

- **Hyperlink every ticket, PR, plan and comment you mention to the owner**, in chat, a
  report or a summary (not in commits), every time and not only the first, including those in
  a subagent's report you relay. Write `[repo#123](url)`: the repo name without the owner, the
  URL with it ([ci#159](https://github.com/jbhirsh/ci/pull/159)); a bare `#123` is never
  enough. A plan or a specific comment (a decision, a review, a Revisions row, a results
  comment) gets its own deep link, never just the issue's:
  - a comment: `.../issues/<n>#issuecomment-<id>`;
  - a PR review or its comment: `#pullrequestreview-<id>` or `#discussion_r<id>`;
  - a Revisions row: the Plan comment's link.

- **Keep a live task checklist for any multi-step or long-running work.** Use the session's
  checklist tool (`update_progress_checklist` or the equivalent) so the owner can see what is
  happening without asking:
  - post it when the work starts, listing the steps in order;
  - show each step as done, in progress or next, with one in progress at a time;
  - update it as each step finishes, never in a batch at the end;
  - bring every line to its true end state before the final reply.

## Stacked PRs

Use a GitHub stack when a plan has three or more PRs that each build on the one before, so each
step reviews on its own. A single PR, or PRs that don't depend on each other, don't need one.

- Branch each PR off the one below it, and set its base to that branch; the bottom PR's base
  is `main`. All in this repository: a stack can't cross forks.
- Create the stack through the REST API, which needs no `gh stack` CLI (the session's `gh`
  allows only `gh api`). It takes two or more existing PRs, bottom first:

  ```sh
  gh api -X POST repos/jbhirsh/<repo>/stacks --input - <<'JSON'
  {"pull_requests":[<bottom PR number>,<next PR number>]}
  JSON
  ```

- Read and change it with `GET /repos/{owner}/{repo}/stacks`, `.../stacks/{number}`, and the
  stack's `add` and `unstack` endpoints. GraphQL only reads stacks.
- Branch protection and required checks are judged against the stack's base. Merging goes
  bottom-up and is the owner's, as for any PR (see "Never"); never turn on auto-merge.
- Each PR still says `Part of #<issue>` and has its own description; the PR's Plan table lists
  the stack's steps.
- This repository already has one: stack 44, of [ci#39](https://github.com/jbhirsh/ci/pull/39) and
  [ci#40](https://github.com/jbhirsh/ci/pull/40).
- A workflow that gates a PR has no `branches:` filter on `pull_request`: a stacked PR's base is
  another branch, so a filtered workflow never runs on it and its checks (and screenshots) never
  appear.

## Commits

- **An imperative subject, a body saying why, and the `Co-Authored-By:` trailer.** One
  logical change per commit. Amend or squash your own branch freely before it merges, but
  never amend, rebase or force-push `main`.
- **A branch holds only its final design.** When the design changes or a commit needs a fix,
  rework the earlier commits rather than adding a revert or a fix on top, so each commit is
  one change the PR keeps. Never leave tried-and-dropped work for a squash merge to hide.

## Never

- `git add -A` or `git add .`: stage files by name.
- Change a test to make it pass: fix the implementation.
- Tick a PR's "Screens approved" box, or send a description with it ticked: the tick says the
  owner looked at the screens (`Visual changes`), and the push hook refuses it.
- Turn on a PR's auto-merge: GitHub records it as the owner's. The owner merges, and turns it
  on when they want the PR to merge once its checks pass (`Visual changes` reads the
  "Screens approved" tick, never auto-merge, as the owner accepting a changed screen).
  - The exceptions, by the owner's decision, are tools that turn it on with the owner's
    `BOT_PR_TOKEN`, so the merge starts main's workflows. Even there, you never turn it on.
    - jbhirsh/ci's sync (jbhirsh/ci#109) turns it on for its own `bot/sync-files` PR in each
      app, bound to the head it checked. That PR holds only files jbhirsh/ci has merged, byte
      for byte, and the app's required checks still gate it, `Visual changes` included, which
      holds it if a screen changed. The sync's `auto-merge` input turns it off.
    - The README screenshot bot (`readme-screenshots/publish.ts`) turns it on for its own
      `bot/readme-screenshots` PR, which holds only the screenshots it captured from main.
      The app's required checks still gate it, `Visual changes` included.
    - `dependabot-merge/enable.ts` turns it on, once, for Dependabot's npm bump: in the apps
      from autofix and visual review, once `Visual changes` finds no change (an app with a
      `visual-review` key); in jbhirsh/ci from its own `dependabot-merge.yml`, once CI has run.
      The required checks still gate it, `Visual changes` included where the app has it: a
      changed screen on a bot's PR with auto-merge on fails,
      so it holds the PR until a person turns auto-merge off and merges it.
      When GitHub refuses auto-merge because the PR is already clean (CI has finished), it
      merges the PR at once instead, by rebase, with the same token and the same gates.
- Install packages outside the project root.

## Code

- **Validate only at boundaries.** Check untrusted input where it enters (an API handler or
  response, a URL or form value, an environment variable, stored data) and trust it after
  that. Don't add defensive checks for states the code itself can't produce: they hide real
  bugs.
- **Fix weekly-audit findings rather than suppressing them**, where the repo runs the weekly
  audit. knip and jscpd are expected to report nothing: an unused export goes, a real
  duplicate becomes a shared helper, and a deliberate jscpd exception says why beside its
  ignore entry or marker.

## Tests

- **A flaky test is a bug.** Find why it fails and fix that, in the test or the code,
  whichever is wrong. Never re-run CI or add a retry to get past it.
- **Property tests for pure helpers taking outside input.** Input a person, a link, the
  browser or an API hands over is generated by the hundred (fast-check, in
  `*.property.test.*` beside the example tests), and the test states what must hold for all
  of it: never throws, reads back what it wrote, stays in range. A failure prints its seed
  and smallest counterexample; fix the code, or the property if it claimed too much.

## CI

- **Shared CI tooling lives in jbhirsh/ci.** The apps' workflows call its tools at `@main`
  and keep their own triggers and job names (the required checks); an app's settings for
  each tool are its key in `.github/ci.json`, and how a tool works is in its headers. Change
  a tool in jbhirsh/ci, never by copying it into an app, and a file the apps hold in step
  (jbhirsh/ci's `sync/manifest.json`) there too: the next sync reverts an app's edit.
- **A required workflow has no trigger-level `paths:` filter.** A filtered-out workflow
  never reports, so its required check waits forever. Decide inside the job and skip the
  expensive step: a skipped step or job still passes.
- **One-off scripts and workflows never go on `main`.** A migration, backfill or cleanup
  that runs once runs from its own branch. A workflow there uses an `on: push` trigger
  filtered to that branch, since `workflow_dispatch` only works once the file is on the
  default branch. Record what it did and its result in the issue, then close any PR for it
  unmerged and delete the branch. `main` holds only what keeps being used.
- **No fixed-time waits.** CI, scripts and tests never pause for a duration we picked so
  that something else can happen: no `sleep N`, no `waitForTimeout`, no `setTimeout`
  promise delay, no polling every N seconds up to a deadline, no settle or quiet period
  (including a framework settle that always runs to its limit), no retry after a pause, no
  rate-limit pacing (a fixed delay between requests, or sleeping out a `Retry-After`), and
  no retrying a failed test in CI, such as Playwright's `retries` (a flaky test is a bug).
  Each is a guess: too short makes a flaky check, too long holds a runner, and either can
  hide a real bug. Instead:
  - **React to the event**: a workflow trigger (`deployment_status`, `workflow_run`,
    `check_suite`) or `needs:`.
  - **Use a call that returns when the thing happens**: a process's exit, a server's own
    "listening" line, a log stream read until the line, `simctl bootstatus -b`.
  - **Use the test framework's condition wait on the end state**, which returns as soon as
    it holds: Playwright's web-first assertions and `waitFor`, `expect.poll`,
    `toHaveScreenshot`'s stability check, Maestro's `extendedWaitUntil`, XCTest's
    `waitForExistence`.
  - **Or refuse and name it**: if a prerequisite isn't ready, fail at once, saying what's
    missing and what to do.

  Allowed, as they wait for nothing:
  - a timeout that only ends a hang and is never the success path: a job's or step's
    `timeout-minutes`, a request's timeout, the `timeout` command, a condition wait's own
    failure limit;
  - one immediate retry, with no pause, when a third party fails for a moment (a 429 or
    503, a service unreachable while a step sets up, a test driver that dies under a
    run), never for our own code or a test's own failure;
  - up to three re-runs of a job GitHub never started (it found no runner), each once the
    last has finished (`rerun-unstarted/`): it ran nothing, so a re-run can hide nothing;
  - `setTimeout(…, 0)` in a unit test, a yield to the next turn rather than a wait;
  - a pause in a GIF scenario that holds a frame for whoever watches.

  A unit test never sleeps for real: it uses fake timers, or waits for the outcome.

- **Adding or renaming a required job means updating the branch rule.** The rule requires
  checks by job name, so a renamed job is no longer required, and a new one isn't until the
  rule names it; meanwhile bots' PRs auto-merge without it. Update the rule in the same PR.

## Data (Turso)

BoardGames and fog-and-frontier keep their data in Turso (libSQL). Each app's `CLAUDE.md` holds
its exact hosts and its own data traps; these rules are the same in both.

- **Read and edit data directly; change the shape only in code.** A table, column or index
  changes through the app's own migration or schema code, never a statement sent from a
  session.
- **No token, ever.** The cloud environment holds the Turso tokens as network secrets. Send
  the request with **no `Authorization` header**; the proxy adds it. Never ask for, look for,
  print or save a token.
- **The request:**

  ```sh
  curl -s -X POST "https://<host>/v2/pipeline" \
    -H "Content-Type: application/json" \
    -d '{"requests":[{"type":"execute","stmt":{"sql":"SELECT 1"}},{"type":"close"}]}'
  ```

  An argument is typed (`{"type":"text","value":"x"}`, an integer's value a string). Each host
  is exact, as a wildcard doesn't match. The token reads, adds and updates, with no deletes or
  schema changes, and expires about every 30 days: when a request is refused as unauthorized,
  tell the owner.

- **Preview first.** Try an edit on preview. Ask the owner before changing anything visitors
  see on production, and reply with the old values of every row you change so it can be
  reversed. Every PR's preview shares one database, so never change what its smoke check
  needs.
- **Reads check production too**: it can hold rows preview lacks.
- **Read the row first**, and keep related columns in step (a text value with its min and max).
- **Never read or print `auth_*` rows** (sessions, tokens, passkeys), though the token allows
  it.
- **Never delete a record this way**: the app's own Delete or Remove also removes what hangs
  off it (files, reviews, photos).
- **A session started before the secrets existed can't reach the database**: start a new one.
- **sift has no database.**

## Docs

Put each line where the person who needs it reads it, when they need it:

| Place                                                                         | For                                     | Holds                                                                                                                                                                                     |
| ----------------------------------------------------------------------------- | --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Nowhere                                                                       |                                         | What a check fails on. Its failure message says how to fix it; if it doesn't, fix the message.                                                                                            |
| The code: a module's header, a function's JSDoc, a config or workflow comment | Whoever edits that file                 | What it does, why, and its traps. Change it with the code.                                                                                                                                |
| `README.md`                                                                   | Visitors                                | What the project is, its main technologies and what each gives it, the main parts of its architecture                                                                                     |
| `CONTRIBUTING.md`                                                             | People working on it                    | Installing, running, testing and deploying; one-time setup (secrets, GitHub settings, Pages); the required checks                                                                         |
| `CLAUDE.md`                                                                   | Every Claude session, so it stays short | Commands that aren't obvious, traps that cross files, rules no tool enforces, and pointers only where names don't tell. No file-by-file map: folder names and module headers are the map. |
| `claude-rules/DESIGN.md`                                                      | Whoever makes or reviews a screen       | The shared design guidelines and layout checks; not loaded in every session                                                                                                               |
| `claude-rules/LOCAL-REVIEW.md`                                                | Whoever shows a screen live             | A branch run live on the owner's Mac, in her browser pane, with no PR; not loaded in every session                                                                                        |
| These shared rules                                                            | Every Claude session in every repo      | What `CLAUDE.md` would say in every repo                                                                                                                                                  |

None of them repeats another.
