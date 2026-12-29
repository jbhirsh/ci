# Shared rules

These rules hold in jbhirsh/ci and in each app that uses its CI tooling. They live only in
jbhirsh/ci, in `claude-rules/CLAUDE.md`; change them there. Rules enforced by tooling aren't
repeated here.

## New features

Before you start a new feature, read `claude-rules/FEATURES.md` and follow it. It is in
jbhirsh/ci's `claude-rules/`, beside these rules in the clone the session setup makes. Without a
clone, read it with `gh api repos/jbhirsh/ci/contents/claude-rules/FEATURES.md`.

- A new feature goes through ticket, plan, mockups, plan review and the owner's approval before any
  code. A changed screen also gets a screens review before the feature is called ready.
- Each step has a fixed name, "Step N · Name", and the thread's checklist uses exactly these names.
- Bug fixes and chores skip steps 1 to 7. Every PR still gets steps 9 and 11 to 13, below.
  `node <ci clone>/claude-rules/flow.ts checklist jbhirsh/<repo> <issue> --bugfix` lists them.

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
  once. It checks commit messages, Prettier, Semgrep, the description, lint, types,
  layering, related tests and the writing limits in code comments.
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
  - **Rebase an open PR only for a conflict or a fix it needs from `main`**, never because `main`
    moved. Each rebase restarts every check. A hook refuses the push otherwise, and says how to
    name the fix. A PR stacked on another still follows the one below it. Sift's rule
    still wants a branch up to date before it merges.
  - A "This PR is red" comment (`red-prs/`) names a conflict or a failure your PR has. Fix it then.
    The comment is edited hourly as faults go, and goes once nothing is wrong.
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
     skip a draft (the eval).
  4. Stay on the PR and fix what they find; a push to a ready PR is reviewed again. Say nothing to
     the owner about it being ready until all of them have passed. Look at the checks again right
     before you say so.
  - The one exception is `PR / Visual changes` on a PR that changes a screen. It passes only once the
    owner ticks the Checklist's "Screens approved" box.
    - Mark the PR ready without it. Once everything else has passed, say it is ready and that the
      screens are the owner's last step. Give the link to the review page.
    - The `Screens review:` line is yours to add first. Visual review adds the box, and you never
      tick it.
    - A push opens it again, unless it only rebased and every picture is the same. Tell the owner
      when it needs a new tick.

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

## Working in parallel

Threads and subagents can share a machine. Two of them in one checkout, or on one port, break each
other.

- Each agent that edits works in a git worktree of its own, on a branch of its own.
- A subagent that only reads or reviews changes no file and runs no `git checkout` or `reset`.
- Run one browser test, GIF or preview server at a time on a machine. Their ports are fixed, such
  as BoardGames' 4174 and fog-and-frontier's 4173.
- Only the thread's main agent runs `flow.ts`. It keeps one current issue for the machine.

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
    (`rerun-unstarted/`, in sift). Each starts once the last has finished. The job ran nothing, so a re-run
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
| `claude-rules/FEATURES.md`                                                    | Whoever starts a new feature            | The new feature flow, from ticket to screens review; not loaded in every session                                                                                                          |
| `claude-rules/DESIGN.md`                                                      | Whoever makes or reviews a screen       | The shared design guidelines and layout checks; not loaded in every session                                                                                                               |
| `claude-rules/LOCAL-REVIEW.md`                                                | Whoever shows a screen live             | A branch run live on the owner's Mac, in her browser pane, with no PR; not loaded in every session                                                                                        |
| These shared rules                                                            | Every Claude session in every repo      | What `CLAUDE.md` would say in every repo                                                                                                                                                  |

None of them repeats another.
