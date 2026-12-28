# The new feature flow

This file is part of jbhirsh/ci's shared rules (`claude-rules/CLAUDE.md`). It is not loaded in every session.
Read it before you start a new feature, and follow it to the end. Steps 9 and 11 to 13
are in `CLAUDE.md`, as they hold for every PR.

## New features: ticket, plan, mockups, review, approval

Every new feature request follows these steps, in this order. The plan is drafted and reviewed in
Claude first. It reaches the issue only once the owner approves it.

- Each step has a fixed name, "Step N · Name", and the thread's checklist uses exactly these names.
  Mockups and Screens review appear only when a screen changes.
- Bug fixes and chores skip steps 1 to 7.
- Step 9, Code review, is in `CLAUDE.md`, under "Before opening a PR". That is where its rules sit.
- Hooks refuse the moves that skip a step. Each message names its step and the fix. They refuse an
  issue, a Plan comment or a PR description that breaks the writing limits too (Writing, in `CLAUDE.md`).
- Print the checklist with `node <ci clone>/claude-rules/flow.ts checklist jbhirsh/<repo> <issue>`.
  `--screens` adds the two screen steps, and `--bugfix` lists steps 9 to 13.
- Record the owner's explicit approval with
  `flow.ts approve jbhirsh/<repo> <issue> --message <id of their message>`.

The steps:

- **Step 1 · Ticket.** Open a GitHub issue in this repo. None is needed when an open one covers the
  request.
  - The body holds only:
    - a first section, Goal for a feature or Problem for a bug, with no sub-label inside it:
      - a Goal is one "make X so that Y" sentence, then the why as bullets;
      - a Problem is what is wrong and why it matters;
    - Acceptance criteria, as a checkbox list (`- [ ]`);
    - Examples and Out of scope, where they help;
    - Coordinates with (linking related issues).
  - The body never holds the approach.
  - Link wherever you can, in the body, the Plan comment and Revisions alike. Link:
    - issues and PRs, with a few words on what they are or why;
    - the comments a decision came from;
    - source files (blob links) and repos.
  - Put anything copied, run or read verbatim in a fenced code block with a language (`sh`, `json`,
    `text`). This holds in the body and the Plan comment alike. It covers commands, error and log
    messages, commit messages, config snippets and file trees. Names and paths inside a sentence
    stay inline code.
  - Once the Plan comment exists (step 7), edit "The plan, with its revisions, is in [the Plan
    comment](URL)" into that first section. Until then the first section says the plan is in review
    in Claude.
  - An existing issue whose body holds the approach, or that has no Plan comment:
    - Move the approach into a Plan comment.
    - Rewrite the body as the Goal (Problem for a bug), Acceptance criteria (checkboxes) and Out of
      scope. The old Problem becomes the Goal. The old What to add and Scope become criteria and out
      of scope.
    - Add a Revisions row ("**Restructured.** Approach moved from the body into this plan").
    - Don't paste the old body anywhere (GitHub keeps its edit history).
    - The owner asked for this structure: edit the body without asking.
- **Step 2 · Draft plan.** Draft the plan in a local file, not on the issue and not yet shown to the
  owner.
  - It uses the layout of `.github/ISSUE_TEMPLATE/feature.md` in jbhirsh/ci. That is Status, In
    short, How it works, Decided, What could break, Rollout, Details, Revisions. Keep its Status
    line in step with these steps.
  - Write for a reader who only reads the top:
    - the top stands alone and lines are short;
    - bullets, numbered steps, checkbox lists and tables beat paragraphs. This holds in the issue
      body as much as here, its Goal, Examples, Out of scope and Coordinates too.
  - Link and fence as the ticket step says.
  - Revisions: a heading row for each batch of changes, then one row for each change under it. Start
    the change's row with "↳". The newest batch comes first, and rows have no numbers.
    - "What changed" opens with a short bold title, then the change.
    - The last column says who: the owner, a review agent, or you. It states the question asked or
      the decision in plain words, never a bare quote ("You, asked whether X: yes"). Quote them only
      when the quote stands alone, and link the source.
- **Step 3 · Mockups,** only for a plan that changes a screen. That is a new or changed screen or
  page, or a new or changed state of one. Read `DESIGN.md` first (below).
  - First run the app locally and capture the real screens the change touches. Build the mockups
    from those captures or the app's own components, never an invented page.
  - Build them locally, as live HTML files from the app's own styles and components. It is a
    throwaway build, never committed.
  - They belong inside the plan step or feature they show, next to its text, never in a separate
    mockups section.
  - Give 2 to 4 options (A to D), each as DESIGN.md's "What every mockup shows" says. Each is dark,
    with a short description, why, pros and cons, and your recommendation.
  - Lay them out to compare, in a 2 by 2 grid on the phone: A, B, then C, D. Show them at 402px
    where there is room. In a narrow pane such as the chat panel, scale them down evenly and never
    stack them.
  - Each option's name, description, why, and pros and cons sit above its own picture, never in a
    separate write-up elsewhere.
  - The desktop grid and the light and other views go in a fold (`<details>` on GitHub).
  - Before the review, measure the page at full width and at 640px, the chat pane, and fix what
    fails. DESIGN.md's "What every mockup shows" says what to measure: 2 by 2 kept, centring, button
    size, nothing off-screen. The reviewer agent measures it again.
  - Do not wait for CI for these. The app's own visual review still runs on the PR that builds the
    screen. An app's mockup run is kept for when the exact CI rendering matters. Its `CLAUDE.md`
    gives the command, with `mockup_patch` and `mockup_issue`.
  - When the owner wants to click through the real app, not a mockup, run it on her Mac.
    `LOCAL-REVIEW.md`, beside `DESIGN.md`, says how.
  - `DESIGN.md` is in jbhirsh/ci's `claude-rules/`, beside these rules in the clone the session
    setup makes. `CONTRIBUTING.md`'s "The shared Claude rules" describes that clone. Without one,
    read it with `gh api repos/jbhirsh/ci/contents/claude-rules/DESIGN.md`.
- **Step 4 · Plan review,** before the owner sees anything. Spawn a reviewer agent on the draft and
  the mockup files. Brief it with the issue, these rules and DESIGN.md but not your reasoning, so
  its read is independent.
  - It checks the plan, and each mockup:
    - every unchanged element against the live app, where it must exist;
    - the screen as a whole, not just the changed part;
    - DESIGN.md's layout checks. It measures the grid, centring and button sizes at full width and
      640px itself.
  - It runs `node <ci clone>/prose/check.ts <draft>`, and reads the draft against the writing guide
    (Writing, in `CLAUDE.md`) for what the script can't judge.
  - Record its findings only as Revisions rows, with no separate comment for a review. Include the
    ones you reject, with the reason, and a clean review too ("review: no findings").
  - Fix what it finds.
- **Step 5 · Review page,** shown to the owner in Claude. Where you have the Artifact tool, publish
  the draft as a review page. It is the plan, with the mockups inline in their steps. The owner can
  then use the comment pointer on any line or any part of a mockup. You can reply and edit in the
  same threads. Without that tool, show the plan and mockups in the chat.
  - A change the owner asks for is made in the review page and logged as a Revisions row. Reply in
    the thread saying what changed.
  - An owner's answer to a question is a Revisions row as well (the question and the decision).
- **Step 6 · Approval.** Wait for the owner's approval of the plan and its mockups before writing
  code.
- **Step 7 · Plan comment.** Only then post the plan as ONE comment on the issue, titled "Plan
  (current)", with Status "approved". Edit it in place afterwards, so it always holds the latest
  approved plan.
  - The owner's approval on the review page is also the approval to post to the issue. Post the Plan
    comment at once, without asking again.
  - Post it with an empty `<!-- pictures:<block> --><!-- /pictures:<block> -->` pair under each step
    that has mockups. Then put the picked option's pictures in through the pictures route, with the
    other views in a `<details>`. `CONTRIBUTING.md`'s "Pictures from a session" covers a plan's
    mockups.
  - Earlier plan and review comments on the issue (jbhirsh/ci#109 is the example):
    - Fold what is still true into the plan, and note any decision one carried in a Revisions row.
    - Collapse one only when it holds something the plan lacks, under a `Superseded` note that links
      the Plan comment. Put it inside `<details>`, its text unchanged, with blank lines around its
      Markdown so tables still render.
    - Never delete one.
  - A change after approval is made in Claude and shown to the owner. Copy it into the comment only
    once they approve it.
- **Step 8 · Implement** against the approved plan, ticking each acceptance criterion as it is met.
  - If the owner approves a change to the plan or its mockups,
    update the Plan comment as step 7 says. Add a Revisions row, and tell the user.
  - A PR that is one of several leaves the issue open. Tick what it meets, and set the Status to
    implemented when every criterion is ticked.
- **Step 10 · Screens review,** for a plan that changed a screen. Publish a second Claude review
  page, of the finished screens, with the Artifact tool, for the owner. Do it once the code is
  written and reviewed (step 9), and before the feature is called ready.
  - **Build the whole screen from the approved mockup**, not only its new parts. An element the
    mockup doesn't show is removed, or listed as a deviation with its reason.
  - Build and run the app locally and take screenshots of the finished screens: dark, the iPhone at
    402px. Cover every state the approved mockups showed (normal, empty, loading, error).
  - Capture the mockup the same way (402px, dark, its frame cropped off), so the pair is comparable.
  - A screenshot is one screen, never a whole scrolling page. Visual review fails a new or changed
    one taller than 2.4 times its width (ci#247).
  - Keep the approved mockups' images for this. They are the picked option's pictures in the
    Plan comment (step 7), so a later session finds them there.
  - **Check every pair before the owner sees it.** Write each state's checklist, with one entry for
    each element of the mockup. An entry holds its box, and `match`, `deviation` or `extra` with a
    reason. Then run the tool from the ci clone. The header of `visual-review/mock-check/cli.ts`
    says the file formats:

    ```sh
    node <ci clone>/visual-review/mock-check/cli.ts pairs.json
    ```

    - Fix what it fails, or list it openly as a deviation with its reason. A height gap over 8px is
      never waived: redraw the mockup at the real screen's height, or fix the build.
    - Run the layout lint on each state first, and put its `<state>-lint.json` in `pairs.json` as
      `lint`. It measures centring on the glyphs' ink, widths, edges, gaps, text sizes, tap areas
      and the screen edge. It holds the build to the mock:

      ```sh
      node <ci clone>/visual-review/layout-lint/cli.ts lint --url <build url> --mock <mock url> --name <state> --out <dir>
      node <ci clone>/visual-review/layout-lint/cli.ts page <dir> --title "<screen>"
      ```

      - **Findings.** A finding fails until it is fixed or marked `data-lint-ok="rule: reason"` in
        the code. That mark is allowed only when the owner has approved that specific exception.
        Quote their approval in the reason. The review page lists every override as a warning for
        them.
      - **Text sizes.** Five is the most a screen may use, and exactly five is a warning. A phone
        reads best with four.
      - **Names.** The review page names a group of pieces from the nearest `data-lint-name="…"`,
        aria-label or short heading before it. Put `data-lint-name` on the container of a repeated
        piece (a chip grid) to give it a better name.
      - **Keys.** Put the same `data-lint-key="name"` on the same piece in the mock and the build (a
        switch's track and thumb, say). The lint pairs those by name, whatever their tags. It
        reports one that is in only one of them. A piece with no name is plumbing and is not
        compared.
      - Keep names short: a `data-lint-name` or `data-lint-key` over 30 characters is a warning on
        the page.
      - **The mock starts from main's own page, never a drawn one.**
        `cli.ts snapshot --url <main's running app> --out mock.html` freezes its html in the state
        under review. Only the feature is edited in it.
        - Name main's running address as the state's `main` in `states.json`. A state with a mock
          and no `main` is refused.
        - The lint holds the mock to main everywhere outside the feature's regions. A difference
          there fails as an edit the mock must undo.
        - The feature's selectors must match in the mock and in the build, or the page is refused.
      - **Coverage.** Everything the feature adds to the app's html, against main's, must appear in
        some state's measured items. That is each control and text by role and name, hidden menus
        included. It is read from the DOM of every state that names a `main`.
        - `cli.ts run` (or `cli.ts coverage states.json`) fails
          `coverage: "<name>" is new in the build … add a state that opens it`. `page` is refused
          until none is left.
        - A name no screen can show goes in the manifest's `coverageNotShown` with its reason.
      - **Semantic html.** Build the mock and the build with it (roles, aria-labels, headings), as
        the page's component names come from it. A piece with no name fails the lint.
      - Whoever owns the mock or the build fixes what the lint finds there. An owner's comment on
        the page that no rule caught is a rule to add (`round`), not only a fix.
      - **Feature regions.** Mark each region under review `data-lint-feature="name"`, so the page
        can outline where it is. Or give the state `feature: [css selectors]` in `states.json`.
      - **One component.** A mock of one component, such as a panel or a sheet, names it. `scope` in
        the build and `mockScope` in the mock are css selectors. Both pictures are cut to that
        component. A mock much smaller than its build with no scope fails.
      - **More than one state.** List them in a `states.json` and run `cli.ts run states.json`. Its
        three passes are every mock, every build, then each against its build. Items missing or
        extra count as drift.
        - `--only <state>` runs one again, and `--watch` runs a state again as its local files
          change.
        - `--views phone` runs the phone screens first. Fix them, run them again, and publish the
          phone page (`page <dir> --views phone`). The desktop screens (`--views desktop`) can still
          be in the making.
        - `page` writes the page only when the passes it feeds are clean and current.
      - **Publish once a round.** The account is capped at 200 artifact publishes a day. So publish
        a review page once for each round of the owner's feedback.
        - While she comments, change and publish nothing.
        - When she presses Done, run `cli.ts round <dir> --comments comments.json --threads <n>`.
          Each comment is classified as an existing rule's miss, a new rule, or not a rule.
        - Fix everything, run again and publish once.
        - A hook on the Artifact tool holds a second publish in the same round. It logs every
          publish to `/mnt/project-files/logs/artifact-publishes.log`.
      - **The page is linted too.** `page` writes the review page (`<dir>/index.html`). It then
        lints that page itself at 402px and 1470px, printing the result.
        - Any other artifact, a plan page too, is linted the same way before it is published, with
          `cli.ts check-page <file>`.
        - The hook holds one that was not, an edit by replaced text (`edit_version`) included.
          Change the file, `check-page` it, publish it.
      - Publish the review page with the Artifact tool, its pictures as `files`. It replaces a page
        of raw pixel diffs. The hook holds a page edited after `page` linted it. The page's Done
        button needs the `db` and `comments` capabilities when published.
      - `--mock` is one screen at phone size, never the 2 by 2 options page.

    - Then spawn a review agent, briefed with the mockup, the build screenshot and these rules but
      not your checklist. It lists the elements itself and runs the tool with its own checklist. Its
      output goes on the page.

  - Show each approved mockup beside its finished screenshot, with the tool's diff, its output as it
    is, and the deviations. The owner can then comment on any part of it, as in step 5.
  - The feature is not ready until the owner has reviewed that page. Log what they ask to change as
    Revisions rows on the page, fix it, and show the page again.
  - Open the PR and own it through green CI as "After opening a PR" says. The PR links the review
    page in its Checklist, as `- [x] Screens review: <link>`.
  - Visual review adds an open `- [ ] **You:** Screens approved` box when a screen changed, and
    takes it out when none did. Don't add it yourself.
  - The `PR / Visual changes` status fails a PR that changes a screen until the owner ticks that box
    (jbhirsh/ci#223). **Never tick it yourself**, and never send a description with it ticked, which
    the push hook refuses. The tick says the owner looked at the screens.
  - When the page is ready, tell the owner to tick it. A new push opens the box again, so the owner
    approves the head that merges. A rebase that changes no picture keeps the tick.

Bug fixes and chores skip the ticket and the plan. Every PR still gets the review in `CLAUDE.md`.
