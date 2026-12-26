# Shared rules

These rules hold in jbhirsh/ci and in each app that uses its CI tooling. They live only in
jbhirsh/ci, in `claude-rules/CLAUDE.md`; change them there. Rules enforced by tooling aren't
repeated here.

## New features: ticket, plan, mockups, review, approval

Every new feature request follows these steps, in this order. The plan is drafted and reviewed in
Claude first. It reaches the issue only once the owner approves it.

- Each step has a fixed name, "Step N · Name", and the thread's checklist uses exactly these names.
  Mockups and Screens review appear only when a screen changes.
- Bug fixes and chores skip steps 1 to 7.
- Step 9, Code review, comes after step 10 in this file, under "Before opening a PR". That is where
  its rules sit.
- Hooks refuse the moves that skip a step. Each message names its step and the fix. They refuse an
  issue, a Plan comment or a PR description that breaks the writing limits too (Writing, below).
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
    (Writing, below) for what the script can't judge.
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
    approves the head that merges.

Bug fixes and chores skip the ticket and the plan. Every PR still gets the review below.

## Before opening a PR

- **Describe the PR from the repo's own `.github/pull_request_template.md`**, which jbhirsh/ci's
  sync keeps equal to the shared template there.
  - `gh pr create --body` doesn't apply the template: read it and fill it in.
  - A bug fix renames Goal to Problem and Plan to Solution, as the template says.
  - Write every section as bullets, numbered steps, checkboxes or a table. Link every issue, PR,
    comment and file it mentions, with a fenced code block for any command or message.
  - Keep to the writing guide (Writing, below).
  - Findings from your own review before the PR go to the owner in the chat, never in the
    description.
  - When you edit the description later, keep its empty marker pairs (`pr-changes:change`,
    `pr-changes:revisions`, `pr-gif`) and the `pr-changes:index` block. The tools fill only inside
    them, and a description rewritten without them gets no table.
- **Before every push, commit, then push on its own: the preflight checks it for you.** A hook runs
  it on every `git push` of the branch. It blocks the push with everything CI would fail, listed at
  once. It checks commit messages, Prettier on the changed files, Semgrep, and the PR's description.
  Semgrep is installed when missing, with a note when it can't run. A command that commits and
  pushes together is held: commit first.
  - It writes the description's generated parts into the live description itself, so there is no
    order to get wrong. The generated parts are each change's title, commit and files, and the
    Revisions frame for the new head. Run it by hand with
    `node <ci clone>/pr-template/describe.ts body.md` only to write a description before the PR
    exists.
  - What is left is words: the why under each change, and one Revisions row for each change this
    push makes. The header of `pr-changes/revisions.ts` has the grammar. Use plain words, never a
    commit's subject. A rebase is a change too: say what it brought in. Edit the live description,
    then push again.
  - After the push, re-read the live description once. The `PR changes` run it starts turns the
    counts into pictures, and can write an older copy over a later edit. Redo your rows if it did.
  - An agent you brief to push is told to push this way in its brief.
- **A bug someone can see gets a photo, before and after.** This is when the Problem's Example is
  something on a screen or in a rendered page. Examples are a blank card, a misplaced control, or a
  description that shows plain text where pictures belong.
  - The Example then carries a picture of the bug as it is on `main`. The Solution carries one of it
    fixed.
  - Take them from the app's own visual review or a screenshot of the real page, never a sketch. For
    anything GitHub renders, that is GitHub's own page, signed out.
- **Claude attaches every picture**, in an issue or a PR alike:
  - through the app's own tools where they make it: visual review, PR GIFs, or `pictures/attach`
    from a CI run;
  - through the pictures route for one the session took itself. jbhirsh/ci `CONTRIBUTING.md`,
    "Pictures from a session", gives the commands. It also gives the host PR to pass while
    `PICTURES_HOST_PR` is unset.
  - A picture is never left to the owner as a task, a file name or an apology. A description never
    says one is missing or not attached. Where one truly can't be made, the description says in
    words what it shows, and nothing else.
- **A change that moves something needs a GIF.** That is a transition, a sheet or dialog opening or
  closing, a drag, swipe or scroll, or a multi-step flow. Stills alone don't show motion.
  - Commit a GIF scenario for it where the repo's CONTRIBUTING says, so PR GIFs records it. Put an
    empty `pr-gif:<scenario>` marker pair under the change in the description for the GIFs to fill.
  - `PR / Visual changes` holds a PR that adds a screen, a sheet or motion without a GIF. A new screen or
    sheet is a key the crawl finds only on the PR's head. It also holds a PR that adds a
    visual-coverage exception or handwritten scenario.
  - The owner's ticked `No GIF needed: <reason>` or `New exceptions approved` box clears it. Visual
    review adds each only when it would clear something. You never add or tick either.
- **Step 9 · Code review: review the full diff first.** Once the local checks pass, spawn a code
  review agent on the diff, and fix what it finds. Brief it with the issue (if any) and these rules
  rather than your conclusions.
  - Then open the PR: review gates PR creation, rather than following it.
  - The PR says `Closes #<issue>` when it finishes the issue, `Part of #<issue>` when it is one of
    several.

## After opening a PR

- **Step 11 · Open PR: you own every PR you open until it merges.** Open it as a draft. Subscribe to
  its activity right away, with the session's PR-activity subscription, and keep it subscribed.
  - Fix a failing check or a merge conflict as soon as it appears, without being told. Push the fix,
    after writing that push's Revisions rows (above).
  - Fix a conflict by rebasing your own branch onto `main` (never a merge commit) and force-pushing
    it. Force-push any other rework of your own branch too.
  - A failure that isn't the PR's own, such as a newly published audit advisory, is never left red.
    Fix it in its own small PR first, or report it to the owner with the evidence.
- **Step 12 · Green: while a PR waits on CI or auto-merge, keep working.** Wait in the foreground (a
  long timeout), not by ending your turn. An ended turn files the thread under "ready for review",
  which reads as needing the owner when it doesn't. End the turn when the PR has merged, or when
  something only the owner can do is left. A ready PR still waiting on its checks is not that.
- **Answer and resolve every review thread, yours to do.** The branch rule holds a merge while any
  thread is open, and nothing else reads them for you. It doesn't matter who wrote it: Claude
  Review, CodeQL, Semgrep or a person.
  - List them after each push and before marking ready, from the ci clone. An inline bot comment may
    not reach the PR-activity subscription:

    ```sh
    node <ci clone>/pr-template/threads.ts list jbhirsh/<repo> <pr>
    ```

  - Fix each in your next batched push, or reply with why you won't. Good reasons are a false
    positive, or an expected finding such as CodeQL's "unpinned action" on a synced
    workflow. Resolve it once addressed:

    ```sh
    node <ci clone>/pr-template/threads.ts reply jbhirsh/<repo> <pr> <id> "Fixed in <sha>: <what>"
    node <ci clone>/pr-template/threads.ts resolve jbhirsh/<repo> <pr> <id>
    ```

  - Never allowlist or exclude a security finding to close its thread: fix the code, or explain.
  - A PR with an open thread isn't ready. A hook refuses `gh api -X POST …/ccr/ready_for_review`
    until none is left, and the same holds for any other way of marking it ready. A Dependabot PR's
    threads are the owner's.

- **Step 13 · Ready: mark a PR ready for review yourself, once it has passed everything a draft
  runs.** No one else does it.
  1. Wait until every check on the draft has finished and passed, and it has no conflicts.
  2. Claude Review then starts on the draft by itself. Wait for it, and fix what it finds. A fix
     push is reviewed once the draft is green again. Read the result of a run by its id: the check's
     name is green on a skipped run too. If none starts, go on: marking ready reviews it.
  3. Mark the PR ready with the session's ready-for-review call, without asking. Do not add a label.
     Claude Review doesn't review a commit twice
     ([ci#464](https://github.com/jbhirsh/ci/issues/464)). Marking it ready starts the checks that
     skip a draft (the eval, the GIFs).
  4. Stay on the PR and fix what they find; a push to a ready PR is reviewed again. Say nothing to
     the owner about it being ready until all of them have passed. Look at the checks again right
     before you say so.
  - The one exception is `PR / Visual changes` on a PR that changes a screen. It passes only once the
    owner ticks the Checklist's "Screens approved" box.
    - Mark the PR ready without it. Once everything else has passed, say it is ready and that the
      screens are the owner's last step. Give the link to the review page.
    - The `Screens review:` line is yours to add first. Visual review adds the box, and you never
      tick it.
    - A push opens it again: tell the owner when it needs a new tick.

## Issues

- **Issues are the source of truth.** They carry rationale the code doesn't. Check them before
  designing or implementing a feature: `gh issue list`, then `gh issue view <n> --comments`, which
  shows the Plan comment. Check the issues it references too.

## Talking to the owner

- **Hyperlink every ticket, PR, plan and comment you mention to the owner.** That is in chat, a
  report or a summary, not in commits. Do it every time and not only the first, including those in a
  subagent's report you relay.
  - Write `[repo#123](url)`: the repo name without the owner, the URL with it
    ([ci#159](https://github.com/jbhirsh/ci/pull/159)). A bare `#123` is never enough.
  - A plan or a specific comment gets its own deep link, never just the issue's. That covers a
    decision, a review, a Revisions row and a results comment:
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

## Writing

This holds for issues, plans, PRs, docs, prompts and the words an app shows. Follow
[ISO 24495-1](https://www.iso.org/standard/78907.html), the plain language standard. By it,
readers get what they need, find it, understand it and can use it. For words on a screen, `DESIGN.md`
comes first.

- Start with the answer, the decision or what the reader must do.
- Give each sentence one idea. Put conditions and exceptions in a sentence of their own.
- Say who does what. Use the passive only when nobody needs to know who.
- Give each paragraph one topic. Use a heading, list or table when it helps someone find something.
- Cut words that add nothing, such as "really", "very" and "quite".
- When a sentence is too long, cut words first. Then split it, and keep "because" and "so" where
  they link ideas.
- Cut any sentence the reader wouldn't miss, including a closing recap.
- Give the fact, and leave out how important it is. Skip "not just X, but Y", forced groups of three
  and bold for decoration.

A script holds the limits, in CI and in the hooks (`prose/rules.ts` in jbhirsh/ci):

- A sentence has at most 20 words, and an aside in the middle of one at most 8.
- A paragraph has at most 6 sentences, except in app text.
- Run it with `node <ci clone>/prose/check.ts`, on the repo you are in or on the Markdown files you
  name.

## Stacked PRs

Use a GitHub stack when a plan has three or more PRs that each build on the one before. Each step
then reviews on its own. A single PR, or PRs that don't depend on each other, don't need one.

- Branch each PR off the one below it, and set its base to that branch. The bottom PR's base is
  `main`. All in this repository: a stack can't cross forks.
- Create the stack through the REST API, which needs no `gh stack` CLI (the session's `gh` allows
  only `gh api`). It takes two or more existing PRs, bottom first:

  ```sh
  gh api -X POST repos/jbhirsh/<repo>/stacks --input - <<'JSON'
  {"pull_requests":[<bottom PR number>,<next PR number>]}
  JSON
  ```

- Read and change it with `GET /repos/{owner}/{repo}/stacks`, `.../stacks/{number}`, and the stack's
  `add` and `unstack` endpoints. GraphQL only reads stacks.
- Branch protection and required checks are judged against the stack's base. Merging goes bottom-up
  and is the owner's, as for any PR (see "Never"); never turn on auto-merge.
- Each PR still says `Part of #<issue>` and has its own description. The PR's Plan table lists the
  stack's steps.
- This repository already has one: stack 44, of [ci#39](https://github.com/jbhirsh/ci/pull/39) and
  [ci#40](https://github.com/jbhirsh/ci/pull/40).
- A workflow that gates a PR has no `branches:` filter on `pull_request`. A stacked PR's base is
  another branch, so a filtered workflow never runs on it. Its checks (and screenshots) then never
  appear.

## Commits

- **An imperative subject, a body saying why, and the `Co-Authored-By:` trailer.** One logical
  change per commit. Amend or squash your own branch freely before it merges, but never amend,
  rebase or force-push `main`.
- **A branch holds only its final design.** When the design changes or a commit needs a fix, rework
  the earlier commits. Don't add a revert or a fix on top. Each commit is then one change the PR
  keeps. Never leave tried-and-dropped work for a squash merge to hide.

## Never

- `git add -A` or `git add .`: stage files by name.
- Change a test to make it pass: fix the implementation.
- Tick a PR's "Screens approved" box, or send a description with it ticked. The tick says the owner
  looked at the screens (`PR / Visual changes`), and the push hook refuses it.
- Turn on a PR's auto-merge: GitHub records it as the owner's. The owner merges, and turns it on
  when they want the PR to merge once its checks pass. `PR / Visual changes` reads the "Screens approved"
  tick, never auto-merge, as the owner accepting a changed screen.
  - The exceptions, by the owner's decision, are tools that turn it on with the owner's
    `BOT_PR_TOKEN`. That way the merge starts main's workflows. Even there, you never turn it on.
    - jbhirsh/ci's sync (jbhirsh/ci#109) turns it on for its own `bot/sync-files` PR in each app,
      bound to the head it checked. That PR holds only files jbhirsh/ci has merged, byte for byte.
      The app's required checks still gate it, `PR / Visual changes` included, which holds it if a screen
      changed. The sync's `auto-merge` input turns it off.
    - The README screenshot bot (`readme-screenshots/publish.ts`) turns it on for its own
      `bot/readme-screenshots` PR. That PR holds only the screenshots it captured from main. The
      app's required checks still gate it, `PR / Visual changes` included.
    - `dependabot-merge/enable.ts` turns it on, once, for Dependabot's npm bump:
      - In the apps, it does so from autofix and visual review. In one with a `visual-review` key,
        it waits until `PR / Visual changes` finds no change.
      - In jbhirsh/ci, it does so from its own `dependabot-merge.yml`, once CI has run.
      - The required checks still gate it, `PR / Visual changes` included where the app has it.
        `PR / Visual changes` fails on a changed screen in a bot's PR with auto-merge on. So it holds the
        PR until a person turns auto-merge off and merges it.
      - GitHub refuses auto-merge when the PR is already clean (CI has finished). `enable.ts` then
        merges the PR at once instead, by rebase, with the same token and the same gates.
- Install packages outside the project root.

## Code

- **Validate only at boundaries.** Check untrusted input where it enters, and trust it after that.
  It enters in an API handler or response, a URL or form value, an environment variable, or stored
  data. Don't add defensive checks for states the code itself can't produce: they hide real bugs.
- **Fix weekly-audit findings rather than suppressing them**, where the repo runs the weekly audit.
  The audit's knip and jscpd are expected to report nothing. An unused export goes, and a real
  duplicate becomes a shared helper. A deliberate jscpd exception says why beside its ignore entry
  or marker.

## Tests

- **A flaky test is a bug.** Find why it fails and fix that, in the test or the code, whichever is
  wrong. Never re-run CI or add a retry to get past it.
- **Property tests for pure helpers taking outside input.** That is input a person, a link, the
  browser or an API hands over.
  - Generate it by the hundred with fast-check, in `*.property.test.*` beside the example tests.
  - The test states what must hold for all of it: never throws, reads back what it wrote, stays in
    range.
  - A failure prints its seed and smallest counterexample. Fix the code, or the property if it
    claimed too much.

## CI

- **Shared CI tooling lives in jbhirsh/ci.** The apps' workflows call its tools at `@main` and keep
  their own triggers and job names (the required checks). An app's settings for each tool are its
  key in `.github/ci.json`, and how a tool works is in its headers.
  - Change a tool in jbhirsh/ci, never by copying it into an app.
  - Change a file the apps hold in step (jbhirsh/ci's `sync/manifest.json`) there too. The next sync
    reverts an app's edit.
- **A required workflow has no trigger-level `paths:` filter.** A filtered-out workflow never
  reports, so its required check waits forever. Decide inside the job and skip the expensive step: a
  skipped step or job still passes.
- **One-off scripts and workflows never go on `main`.** A migration, backfill or cleanup that runs
  once runs from its own branch. A workflow there uses an `on: push` trigger filtered to that
  branch. `workflow_dispatch` only works once the file is on the default branch.
  - Record what it did and its result in the issue. Then close any PR for it unmerged and delete the
    branch.
  - `main` holds only what keeps being used.
- **No fixed-time waits.** CI, scripts and tests never pause for a duration we picked so that
  something else can happen. Each is a guess. Too short makes a flaky check, too long holds a
  runner, and either can hide a real bug. That rules out:
  - `sleep N`, `waitForTimeout`, or a `setTimeout` promise delay;
  - polling every N seconds up to a deadline;
  - a settle or quiet period, including a framework settle that always runs to its limit;
  - a retry after a pause;
  - rate-limit pacing: a fixed delay between requests, or sleeping out a `Retry-After`;
  - retrying a failed test in CI, such as Playwright's `retries` (a flaky test is a bug).

  Instead:
  - **React to the event**: a workflow trigger (`deployment_status`, `workflow_run`, `check_suite`)
    or `needs:`.
  - **Use a call that returns when the thing happens.** Examples are a process's exit, a server's
    own "listening" line, a log stream read until the line, or `simctl bootstatus -b`.
  - **Use the test framework's condition wait on the end state**, which returns as soon as it holds.
    Examples are Playwright's web-first assertions and `waitFor`, `expect.poll`,
    `toHaveScreenshot`'s stability check, Maestro's `extendedWaitUntil` and XCTest's
    `waitForExistence`.
  - **Or refuse and name it**: if a prerequisite isn't ready, fail at once, saying what's missing
    and what to do.

  Allowed, as they wait for nothing:
  - a timeout that only ends a hang and is never the success path. That is a job's or step's
    `timeout-minutes`, a request's timeout, the `timeout` command, or a condition wait's own failure
    limit;
  - one immediate retry, with no pause, when a third party fails for a moment. It is never for our
    own code or a test's own failure. Examples of such a failure:
    - a 429 or 503;
    - a service unreachable while a step sets up;
    - a test driver that dies under a run;
  - up to three re-runs of a job GitHub never started because it found no runner
    (`rerun-unstarted/`). Each starts once the last has finished. The job ran nothing, so a re-run
    can hide nothing;
  - `setTimeout(…, 0)` in a unit test, a yield to the next turn rather than a wait;
  - a pause in a web GIF scenario that holds a frame for whoever watches, through `gif.hold(ms)`.

  A unit test never sleeps for real: it uses fake timers, or waits for the outcome.

- **Adding or renaming a required job means updating the branch rule.** The rule requires checks by
  job name. So a renamed job is no longer required, and a new one isn't until the rule names it.
  Meanwhile bots' PRs auto-merge without it. Update the rule in the same PR.

## Data (Turso)

BoardGames and fog-and-frontier keep their data in Turso (libSQL). Each app's `CLAUDE.md` holds its
exact hosts and its own data traps; these rules are the same in both.

- **Read and edit data directly; change the shape only in code.** A table, column or index changes
  through the app's own migration or schema code. Never send a statement for it from a session.
- **No token, ever.** The cloud environment holds the Turso tokens as network secrets. Send the
  request with **no `Authorization` header**; the proxy adds it. Never ask for, look for, print or
  save a token.
- **The request:**

  ```sh
  curl -s -X POST "https://<host>/v2/pipeline" \
    -H "Content-Type: application/json" \
    -d '{"requests":[{"type":"execute","stmt":{"sql":"SELECT 1"}},{"type":"close"}]}'
  ```

  - An argument is typed (`{"type":"text","value":"x"}`, an integer's value a string).
  - Each host is exact, as a wildcard doesn't match.
  - The token reads, adds and updates, with no deletes or schema changes. It expires about every 30
    days: when a request is refused as unauthorized, tell the owner.

- **Preview first.** Try an edit on preview. Ask the owner before changing anything visitors see on
  production. Reply with the old values of every row you change so it can be reversed. Every PR's
  preview shares one database, so never change what its smoke check needs.
- **Reads check production too**: it can hold rows preview lacks.
- **Read the row first**, and keep related columns in step (a text value with its min and max).
- **Never read or print `auth_*` rows** (sessions, tokens, passkeys), though the token allows it.
- **Never delete a record this way.** The app's own Delete or Remove also removes what hangs off it
  (files, reviews, photos).
- **A session started before the secrets existed can't reach the database**: start a new one.
- **sift has no database.**

## Docs

Put each line where the person who needs it reads it, when they need it:

| Place                                                                         | For                                     | Holds                                                                                                                                                                                     |
| ----------------------------------------------------------------------------- | --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Nowhere                                                                       |                                         | What a check fails on. Its failure message says how to fix it; if it doesn't, fix the message.                                                                                            |
| The code: a module's header, a function's JSDoc, a config or workflow comment | Whoever edits that file                 | What it does, why, and its traps. Change it with the code.                                                                                                                                |
| `README.md`                                                                   | Visitors                                | What the project is, its main technologies and what each gives it. The main parts of its architecture.                                                                                    |
| `CONTRIBUTING.md`                                                             | People working on it                    | Installing, running, testing and deploying. One-time setup (secrets, GitHub settings, Pages). The required checks.                                                                        |
| `CLAUDE.md`                                                                   | Every Claude session, so it stays short | Commands that aren't obvious, traps that cross files, and rules no tool enforces. Pointers only where names don't tell. No file-by-file map: folder names and module headers are the map. |
| `claude-rules/DESIGN.md`                                                      | Whoever makes or reviews a screen       | The shared design guidelines and layout checks; not loaded in every session                                                                                                               |
| `claude-rules/LOCAL-REVIEW.md`                                                | Whoever shows a screen live             | A branch run live on the owner's Mac, in her browser pane, with no PR; not loaded in every session                                                                                        |
| These shared rules                                                            | Every Claude session in every repo      | What `CLAUDE.md` would say in every repo                                                                                                                                                  |

None of them repeats another.
