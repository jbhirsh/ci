# Contributing

## Setup

Node 24, then `npm ci`. Nothing here is installed into the apps: they run these tools from
their own checkout, with their own dependencies. Some actions need this repo's runtime
libraries: the compare actions' pixelmatch and pngjs, the review's Agent SDK. They install them
into their own copy of this repo.

## Changing a tool

Clone this repo beside the apps (`../ci`), change it, and run it against an app before opening
the PR. Run either the script itself or its self-test:

```bash
APP_ROOT=../BoardGames node <tool>/<script>.ts
```

```bash
node <tool>/selftest.ts ../BoardGames
```

The GIF tool runs as the apps run it, `node gif/cli.ts <scenario>`.

This repo records its job-summary report page the same way (ci#176), from scenarios in
`job-summary/gif/scenarios/`: `node gif/cli.ts job-summary/gif/scenarios/<scenario>.ts`.

The probe runs against a deployment rather than a checkout. `probe/web/run.ts`'s header lists
its inputs, and WebKit comes from `npx playwright install --with-deps webkit`:

```bash
APP_ROOT=../BoardGames PROBE_URL=https://<deployment> node probe/web/run.ts
```

Its node driver runs against the app's built server code, so build that first. For BoardGames
that is `vercel build`'s `.vercel/output/functions/api/graphql.func/`. `probe/node/run.ts`'s
header says what it runs. The runs see only the environment variables the app's
`probe-node.env` names:

```bash
APP_ROOT=../BoardGames node probe/node/run.ts
```

The checks CI runs: `npm run lint`, `npm run typecheck`, `npm run format:check`,
`npm run test:coverage`.

CI runs the tests through `test-limits/`, which holds each to a time limit:

- A file named `*.integration.test.*` holds integration tests. They may start a program or a
  browser, and each has 500 ms.
- Every other test file holds unit tests. They start neither, and each has 100 ms.
- A unit test over 100 ms passes only with a `// slow-test: <why>` comment above it. No comment
  excuses a test over 500 ms.
- GitHub's runners differ in speed. Before timing a test again, `test-limits/speed.ts` times a
  fixed piece of work. On a slow runner the 100 ms stretches to match, at most to 200 ms. The 500
  ms never stretches.
- A slow test's whole file is run again, without coverage, one file at a time, up to three times.
  Its time closest to the limit counts.
- A test that fails in such a run keeps its earlier time. That run never fails the step by itself.
- The owner approves new comments with the PR's "Slow tests approved" box.

To time them here: `node test-limits/run.ts`.

## Required checks

- `Check`: this repo's commit messages, lint, formatting, types, pins, writing (`prose/`) and
  actionlint. Also the tests, at 80% lines per file and within their time limits.
- `Against fog-and-frontier`, `Against sift` and `Against BoardGames`: each tool's self-test
  against that app's `main`, with its dependencies installed.
- `Description Check`: a PR's description held to the shared shape, as in the apps. Once a push
  has moved the PR's head, that includes the Revisions marker pair, with its current revision's
  row filled. `.github/workflows/pr-description.yml` and `pr-template/body.ts`'s header say
  how.
- `Mutation Tests (Stryker)`: this repo's own `mutation/` tool on a PR's scope, as
  `mutation/scope.ts` sets it. `mutation/limit.ts`
  skips a run with over 4,000 mutants to test, and stops one at 30 minutes. `mutation/verdict.ts` fails it under
  `stryker.config.json`'s `thresholds.break`. Ruleset
  `main` requires it (ci#157). Nothing runs after a merge. The weekly
  sweep, `.github/workflows/self-mutation-sweep.yml`, refreshes main's baseline.
- `Claude Review`: the AI review (below).

`.github/workflows/ci.yml` says what the others run.

## The shared Claude rules

`claude-rules/CLAUDE.md`, the rules every repo here follows, exists only here, and no app holds
a copy. Every Claude session loads it from the user rules folder. There
`~/.claude/rules/jbhirsh-ci.md` links to it in a clone of this repo. So a change merged here
applies to every repo's next session:

- **In cloud sessions:** the Default environment's setup script clones this repo beside the
  session's repo and runs `claude-rules/setup.ts`. It does so fresh for every session. The whole
  script is:

  ```bash
  #!/bin/bash
  [ -d ci ] || git clone -q --depth 1 https://github.com/jbhirsh/ci ci
  node ci/claude-rules/setup.ts --cloud
  ```

  `--cloud` also puts the hooks in the session's user settings. It adds the auto mode rules only when
  there are no user settings yet.

- **On your computer:** make the link once, from the folder holding your clone of this repo:

  ```bash
  node ci/claude-rules/setup.ts
  ```

  The link reads the clone as it stands, so pull it to pick up a change.

- **Claude Review** reads the rules from its own checkout of this repo (`review/prompt.md`).
- **The PR description hook** (ci#227) and **the preflight**: `pr-template/hook.ts` runs before
  a Claude session's Bash commands. `.claude/settings.json`, synced into each app from
  `sync/claude/settings.json`, starts it. It finds the clone through the link above, so a
  session without the link isn't held.
  - It blocks a PR create or a description edit while the description isn't in the shared
    shape. It also blocks one that breaks the writing limits (`prose/rules.ts`). An issue or a
    Plan comment is held to those limits too (`claude-rules/flow-hook.ts`).
  - It refuses a `git push` that only moves an open PR onto a newer `main`
    (`pr-template/rebase.ts`). A push that names the fix it needs from there goes through.
  - On a `git push` of the branch it runs `pr-template/preflight.ts`. That checks, within a
    minute:
    - commit messages (`commits/check.ts`'s rules);
    - Prettier on the changed files, with the app's own;
    - Semgrep as CI runs it. It is pip-installed when missing, and is a note, not a block, when
      it can't run;
    - the live description, whose generated parts it writes itself;
    - the app's own `lint`, `typecheck` and `depcruise` scripts, whichever its `package.json`
      has;
    - only the unit tests that import the changed files (Vitest `related`, Jest
      `--findRelatedTests`).

    The app's scripts and tests aren't run again on content they already passed on
    (`lib/passes.ts`). An app's git hooks can skip and record the same passes through that file's
    command line.

    The full test suite stays with CI, as do the browser jobs, mutation tests, evals, build and
    audit. Every problem is listed at once. A refspec push (`HEAD:branch`, `branch:branch`) is
    the same push.

  - It works in the checkout the command works in: the session's directory, then each `cd` and
    a pushing `git -C <dir>`. So a session that starts outside a repo (a project's parent
    folder) is checked too. When GitHub can't be reached the local checks still run.
  - The same hook runs with `--after` (a `PostToolUse` entry) after a Bash command that writes
    commits. Those are `commit`, `rebase`, `cherry-pick`, `am`, `merge`, `pull` and `revert`.
    It holds the commits to `commits/check.ts` at once, so a 73-character subject is amended
    when written.
  - An app with a `.claude/settings.json` of its own gets this one over it on the sync's next
    PR. To keep its own, add a variant for it in `sync/manifest.json`.

## Claude Review

Claude Review runs on the Claude Agent SDK (`review/sdk.ts`). It reviews each version of a PR
once (ci#464):

- **A draft** is reviewed once its other checks pass. `review-when-green.yml` re-runs the run that
  skipped it (`review/when-green.ts`). One of its runs waits for the whole repository, so each
  looks at every draft. CodeQL doesn't count, nor does a screen check that only
  waits for the owner's tick. Nor does an old screenshot row left pending once the branch rule
  dropped it. The audit's autofix draft is left to the `claude-review` label.
- **Marking it ready** doesn't review a commit again if it passed. Marking it ready before then
  reviews it at once.
- **A ready PR** is reviewed on each push.
- **The `claude-review` label** reviews at any time.

An app's settings are in
`.github/ci.json` (`review/settings.ts` says what each does), for example:

```json
{ "review": { "advisor": "opus", "skipBots": ["dependabot[bot]"] } }
```

- **Size.** A PR changing more than 200 files a review has to read isn't reviewed. Lockfiles,
  images, fonts and the app's `review.skip` globs don't count. The run passes with the reason
  in its summary. A review that big leaves most files unread and fails after spending.

  `review/size.ts` has the numbers. No setting or label changes it.

- **Payment.** The owner's Claude subscription pays first ("Subscription first", below). Past its limit, the Max
  plan's API credit pays, in the linked Console organization. The review shows each pass's cost in
  its job summary.
- **Sign-in.** Workload identity federation: the app's stub passes the four IDs and grants
  `id-token: write`. The Console rule matches by CEL, since its subject-prefix match refuses
  GitHub's `repo:<owner>@<id>/<repo>@<id>` subjects. The rule is
  `claims.repository_owner_id == "22871808" && claims.repository_owner == "jbhirsh"`, scope
  `workspace:developer`. An API key (`anthropic_api_key`) works instead.
- **Comments.** It posts with the job's own token, as github-actions[bot]. Each inline comment
  ends with `<!-- claude-review -->`, which autofix's review fixer looks for
  (`autofix/threads.ts`).
- **Dependabot.** With `skipBots`, a bump nobody has pushed to isn't reviewed, and auto-merges
  on CI alone. That is the owner's decision (#68). Once autofix pushes a fix, the PR is
  reviewed.
- **Subscription first.** Each pass runs on the owner's Claude subscription first. A pass it
  stops at its usage limit runs once more on the API (federation or the key). So API credit
  pays only for overflow.

  A pass still stopped fails the check, for every PR. One PR comment says which limit and when
  it resets. Re-run the job after then.

- **The subscription token.** Each app keeps `CLAUDE_CODE_OAUTH_TOKEN` (from
  `claude setup-token`) as an Actions secret. It keeps it as a Dependabot secret too, since
  Dependabot's PRs see only those. Its review stub passes
  `claude_code_oauth_token: ${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}`. Without it every pass runs
  on the API. A fork's PR gets no secrets and no OIDC token, so its review can't sign in and
  fails.

## PR changes

`pr-changes/` fills each change's title, commit and files in a PR's description (ci#79,
ci#100). It shows the line counts as small coloured pictures. You write only why, in bullets
under its empty pair: there is no heading per change.

It is the `Revision Check` job of `.github/workflows/pr-description.yml`. Each app holds that
file, which the sync keeps in step (The sync, below).

- **Until the sync from #109 brings an app the new template**, its PRs keep a `### N.` heading
  above each pair. The tool writes the title under it, so each change shows twice for a while
  (intended). A link to an old change-heading anchor has no target in a description written the
  new way.
- **Names.** The workflow is named `PR description`. Its jobs are `Revision Check` and
  `Description Check`.
- **One row on the Checks tab.** GitHub lists every run. So each run deletes the finished runs
  before it for the same commit (`pr-template/older-runs.ts`). Its own edit of the description
  starts a second run, which removes the first one's row.
- **Visual review.** The check's job starts it when there is something to review, so the
  workflow also runs on auto-merge toggles. Its `workflow_run` listeners name `PR description`,
  for Dependabot's runs.

- **It runs on `pull_request`**, not `pull_request_target`, which GitHub blocks in public
  repositories by default (ci#230). So a same-repo PR runs its own copy of the workflow with
  `BOT_PR_TOKEN`. That is the apps' fine-grained token, as attaching a file needs a person's
  token. A fork's PR gets no secrets.
  - The job checks out and runs nothing from the PR: keep it that way.
  - `pr-changes/action.yml`'s description lists the rules:
    - no checkout and no cache;
    - no PR text in a `run:` line or an expression;
    - the token only on the attach call and the one Revisions edit.
  - A Dependabot run is skipped: its token is read-only and has no secret.
  - A PR with a merge conflict starts no `pull_request` run. So it gets no revision check until
    the conflict is fixed.
- **One run works and one waits** for each PR, in one concurrency group with no `queue: max`. A
  newer event replaces the waiting run, so an older one takes no runner. A replaced waiting
  run shows as canceled until a newer run deletes it. A push also cancels the working run,
  which stays with its old commit.
- **`autofix.exempt`:** the app's `.github/ci.json` needs its entry. Without one,
  `autofix/check-triggers.ts` fails the app's CI for a `pull_request` or `pull_request_target`
  workflow it doesn't list. The sync adds it with the file (a companion in
  `sync/manifest.json`).
- **Revisions:** the same action keeps the description's Revisions block.
  `pr-changes/revisions.ts`'s header says the grammar and the rules.
  - **When it writes:**
    - A PR with one head gets nothing.
    - A description with no revisions marker at all gets the empty
      `<!-- pr-changes:revisions -->` pair back when a push moves the head. It goes above the
      index block, or at the end ahead of a footer rule.
    - Once a push or a force-push moves the head it writes `## Revisions` inside the pair. Row
      1 is for the head the PR opened at, with one for each later head.
    - `revisions: "false"` turns it off.
  - **The shape:**
    - Each revision is a collapsible `<details>`, newest first: the newest is `<details open>`,
      the older ones closed.
    - Its `<summary>` holds three things:
      - the head link, the current one bold with a pointer and `(current)`;
      - a compare link to the head before it (`compare <code>old…new</code>`: GitHub drops a
        link whose whole text is the range);
      - the tool's note (`Opened`, `rewritten from … (N commits dropped)`).
    - Under it is a table `| What changed | Why |` that the AUTHOR fills: one row for each
      change, in plain words.
    - The tool never derives a row from a commit, because this repo reworks and squashes
      commits. It writes one empty row for a revision with none, and keeps every row an author
      wrote.
    - Four other shapes were tried on github.com at 402px and left. They were a table in HTML
      with set widths, one with three columns, a list, and a heading per revision. The owner
      found a table of two columns under a label easier to read on a phone.
  - **What an author can type:**
    - A pipe in a cell is written `\|`. A row with other than two cells is written as GitHub
      reads it. That is the cells after the second joined into it, or an empty second cell.
    - Some tags would end a block, a cell or the table (`</details>`, `<summary>`, a table's
      tags). They are made harmless (`&lt;`) in what an author or a commit subject wrote.
    - A `(current)` typed after a head link in a row is defused with a zero-width space.
    - Text typed outside the blocks stays below them, in order; text typed in a block stays in
      it.
    - A summary an author types with a head link of this repo is read as a revision. Delete it
      to remove it.
    - An unclosed code fence inside the block hides the end marker from the check, as it always
      did: close it.
  - **The size limit:**
    - The block is held to 12,000 characters only by leaving out whole old revisions, with a
      line saying how many. They go oldest first after revision 1, and never the newest.
    - A kept revision's rows are never shortened. Text typed outside the blocks is never left
      out. Shorten it if it is what makes the description too long.
  - **Earlier shapes** are still read and are rewritten as blocks. They are the HTML table of
    ci#132's first push, the two-column Markdown table and the old four-column one. Their Why
    goes in the first row's Why cell, and their What lines are its What.
  - **The token:** it needs the person's token, as an edit by the Actions token starts no
    workflow. The person's edit makes the description check run again on a description whose
    current revision names the new head.
    - A same-repo PR that needs a row and has no token fails the `Revision Check` job (never a
      required check).
    - A fork's PR only gets a notice, and the check stays red until its author adds the row by
      hand.
  - **The first write** rebuilds the earlier revisions from the PR's timeline: the head each
    force-push made, in order.
    - It lists the first and the latest 19 at most, with their true numbers. A line, kept on
      later pushes, says how many are not listed.
    - Each has a compare link and a note where GitHub still has the commits, and "(commits
      replaced by a force-push)" where it doesn't. A note also says when none of a revision's
      commits is still on the PR. Another says when GitHub failed to read its range.
    - Revision 1 says `Opened` unless a force-push came before the head it names. Its first row
      is the goal's first sentence.
  - **What the timeline does not give:**
    - The head a PR opened at, once a force-push replaced it. Revision 1 is then the first head
      a force-push made.
    - The heads of plain pushes: one revision covers the commits of several between two
      force-pushes.
    - A head force-pushed away and never fetched.
    - The opening head of a PR whose timeline names no force-push. The only record of it is the
      push event's `before`. So revision 1 shows the head before the push that first wrote the
      blocks. After two pushes in quick succession, that is the head between them. It is the
      same when the first push's run failed (no token, say).
- **The CI app writes the description** when the repository has the variable and the secret it
  needs. The app is a GitHub App on the owner's account, installed on each repository, with
  Pull requests and Issues write.
  - It needs the `CI_APP_CLIENT_ID` variable (or the older `CI_APP_ID` secret) and the
    `CI_APP_PRIVATE_KEY` secret. `.github/workflows/pr-description.yml` mints its installation
    token with `actions/create-github-app-token` and passes it as `write-token`.
  - An edit by an app starts the workflows an edit by the Actions token doesn't, as the
    person's does. But it spends none of the person's 5,000 calls an hour. Every run in every
    app shares those, and the Revision Check once ran out of them.
  - `BOT_PR_TOKEN` is then only for attaching a picture. Without the secrets the workflow
    behaves as before, with `BOT_PR_TOKEN` writing.
- **`BOT_PR_TOKEN` is spent only on what needs a person.** Visual review names its uploader
  from the repository's owner, with no `gh api user` call. The GIF attach reads the head and
  description with the Actions token (`READ_TOKEN`). The person's token:
  - attaches pictures;
  - opens PRs (sync, autofix, README screenshots);
  - turns on a Dependabot bump's auto-merge, which only a person's token can do.
- **Without a token** (a fork's PR, or no secret) the counts are plain text and the run says
  why. To try the tool here, `BOT_PR_TOKEN` also needs Contents, Pull requests and Issues read
  and write on this repository.

## Visual coverage

Visual coverage fails when a web app offers a screen or sheet that its visual run never shoots.
It holds a PR that adds a feature or motion with no GIF, or exceptions the owner hasn't
approved. This is step 2 of [ci#317](https://github.com/jbhirsh/ci/issues/317). It applies to
BoardGames and fog-and-frontier through the sync, with no setting.

- **What the app offers** is found in the browser, in WebKit, by `visual-coverage/crawl.ts`. It
  finds:
  - every same-origin link, folded to route patterns;
  - every sheet, menu and dialog opened by a control with `aria-haspopup`, `aria-expanded` or
    `aria-controls`, by role and accessible name;
  - whatever an expanded combobox names in its `aria-controls`, whatever its role (a box's list
    of suggestions).

  A control named Delete, Remove, Sign out, Discard, Reset or Clear is never activated.

- **What is shot** is written by the visual run itself to `visual-shots/coverage/`
  (`record.ts`, one fixture in the app's `test`). It is data only: a shot counts when its
  picture exists, and pictures are hashed from the picture.
- **A crawl that takes too long** can be shared between machines. A workflow job sets
  `VISUAL_CRAWL_SLICE` to `1/2` (and another to `2/2`) for one visual project. Each crawls the
  whole app and shoots its share of the keys. `visual-shots/join` puts them together.
- **Those machines can share one crawl per project.**
  - A job sets `VISUAL_CRAWL_SEARCH` to a file. Its run crawls, writes what it found there and
    shoots nothing.
  - It uploads the file, and each shooting job of that project `needs` it. They set
    `VISUAL_CRAWL_FOUND` to the downloaded file, and fail without it.
  - The search job runs the same setup steps as they do, as fonts change what it finds.
- **The owner's screens** (ci#434, `visual-coverage/owner.ts`). An app's `adapter.ts` sets
  `owner` to have them found and shot.
  - `switch(page)` makes the loaded visitor page the owner's without a reload: her session and
    sample data. The visitor's `prepare` undoes it on the next load.
  - `settled(page)` resolves once the page and any open sheet have loaded.
  - `paths` lists sample pages no visitor link leads to.
  - The crawl switches each screen it opens and opens the new controls. It goes up to four
    clicks deep from a load. An Edit button's mode may take a fifth.
  - A screen is shot when a press opens a new pop-up, or is an Edit button or one that unfolds. A
    toggle or a stepper makes no new screen.
  - It never presses Delete, Remove, Reset, Discard, Sign out, Save, Approve, Generate or Find.
  - Her keys end `› as:owner`. A handwritten test of her screen annotates `{ type: 'owner' }`.
- **A route's other pages** (a page a game) are sampled. A route with a panel, tab or flow gets
  up to twelve. An app's adapter sets `everyPage: true` to shoot every page the crawl loads and
  look for what each opens. That crawl runs much longer, so share it between machines (above).
- **A panel, tab or step one crawl passes over fails the check** (`missedKeys` in `compare.ts`). Say
  the desktop crawl found it on a page. The phone's looked inside that page and didn't, though it
  opens the same one on another page. An exception with a reason excuses a real difference. A
  pop-up isn't judged, and a screen every crawl misses isn't caught.
- **Generated shots.** `coverage.spec.ts` takes a shot of every key the crawl finds, in each
  theme and visual project. It goes through the app's own `adapter.ts` (`generate.ts` says what
  it holds). So a new page or sheet is shot with nothing written.
  - An adapter with `another` hands over one more page, in a context of its own, stubbed as the
    test's own. The crawl and the shots then run on several pages at once.
    - Name each picture `<name><suffix>`, with `-light` or `-dark` before the suffix if the app
      adds one. With several pages, a picture named otherwise is not recorded.
  - Only states the crawl cannot reach stay handwritten: error, empty, loading, filled in a
    particular way. Each has `annotation: { type: 'why', description: 'error' }`.
  - A pop-up may need data the device has saved, such as a name box's list of names the phone
    remembers. `saved` in the app's `adapter.ts` reaches it: the localStorage entries a device
    that has used the app keeps.
    - The crawl probes each page again with them (`crawl.ts`, pass 3). `generate.ts` shoots
      what only then opens with them in storage.
    - Every other crawl and shot has those keys taken out, so first-visit shots stay as they
      are.
- **Short keyboard walks.** A test annotated `keys-walked-in` tabs through three items of each
  list of eight or more alike. Its description names the test that walks the list whole.
- **The checks on generated shots** (ci#400). Each shot's page is held to what a handwritten
  one is. That is axe in every theme, and the keyboard walk and reduced motion once a state.
  The layout lint runs once a state too, after those, where `layout-lint/setup` turns it on.
  Its `crawled` input can keep it off generated shots.

  The spec fails after its last shot, naming each broken one. It also names each screen the
  search found that was not shot, unless `visual-coverage.json` gives a reason for it. A failed
  spec uploads no shots, as a handwritten failure does.

  A PR run skips the lint on a screen main already passed with the same build
  (`layout-lint/passed.ts`). The app's screenshot jobs need `actions: read` for that.

- **The comparison** (`compare.ts`) fails:
  - an offered key with no shot;
  - a handwritten shot with no `why` or identical to the generated one;
  - a panel, tab or step one project's crawl passed over (above);
  - a not-shot exception that CI could shoot, unless a crawl passed that screen over.

  The exceptions file is `visual-coverage.json` in the app:
  `{ "exceptions": { "<key>": "<reason>" } }`.

- **GIFs.** `gif-need.ts` says a PR needs GIFs when it adds a key. That is one the crawl finds
  only on its head, against main's crawl (`delta.ts`). It also needs them when it adds motion
  in `src/**` (not a colour transition). The PR then needs one of two things:
  - a GIF scenario with its `pr-gif:<scenario>` marker, whose source names the new key's dialog
    and route (`gif-check.ts`'s `openedBy`);
  - the owner's ticked `- [ ] **You:** No GIF needed: <reason>` box.
- **New exceptions.** A PR that adds an exception to `visual-coverage.json`, or a handwritten
  scenario, needs the owner's ticked `- [ ] **You:** New exceptions approved` box. So the list
  of what the crawl can't reach never grows quietly.
- **Held by `PR / Visual changes`.** Both are held by the required `PR / Visual changes` status, never by
  a check of their own. `visual-review/review.ts` reads `visual-coverage/pr.ts` with the
  Actions token, as data only. The status fails with what is missing until the box is ticked. A
  new head opens these boxes again: Screens approved, New exceptions approved, No GIF needed.
  "Slow tests approved" (`test-limits/box.ts`) opens only when its list of tests changes.

  The hook refuses an agent's tick of any of them. A bot's PR has none of the first three boxes.
  It still needs "Slow tests approved" when it excuses a slow test.

- **After a rebase.** One that changes no picture keeps "Screens approved".

- **Boxes only when needed.** The review itself adds each owner box to the Checklist, open, while
  ticking it would override something. It takes the box out once it wouldn't. It does that with
  `lib/owner-box.ts`'s `syncBoxes`, which any check with a box of its own can call.

- **The job summary** still prints both reports. The coverage report fails the visual job on a
  finding, for every app at once. The GIF step in the summary never fails it.

Run the report by hand from an app's checkout with
`node <ci clone>/visual-coverage/cli.ts report visual-shots`.

## Visual review

Two synced callers start it:

- `sync/callers/visual-review.yml` runs when its screenshot workflow or the GIF bot finishes.
  The description's job also starts it after an edit, a push or an auto-merge change. It does so when there
  is something to review (`visual-review/start.ts`). Dependabot's job can't, so the description
  run's finish starts it then. It shows no row on a PR, only the `PR / Visual changes` status.
- `sync/callers/pr-screens.yml` is fog-and-frontier's alone, until its visual-review.yml listens
  for the description tool. The sync deletes it from the other apps (ci#465).

`visual-review.yml` (synced to BoardGames and sift) and fog-and-frontier's `pr-screens.yml` run
one action, `visual-review/all`, in one job. It finds the reviews the event calls for,
reviews each, and puts its table in the description. The reusable
`.github/workflows/visual-review.yml` is what the apps called before ci#230 and stays until no
app does.

- **A merge that changes no screen takes no pictures on main** (`visual-shots/reuse.ts`).
  - Main reuses the pictures of the merge before it. A file under `scripts/` counts as a change
    only when a file that can change a screen uses it (`visual-shots/scripts.ts`). An edit of
    `.github/ci.json` counts unless it changes only settings main's pictures don't depend on
    (`ui-scope/settings.ts`).
  - While that merge's run is still going, main's run only names its commit
    (`visual-shots/same-as.ts`). Visual review compares with that commit, and its run isn't
    cancelled.
  - If that run then fails, visual review starts main's screenshots again
    (`visual-review/retake.ts`).
  - Pictures over a week old aren't reused.

- **A push that changes no screen keeps the PR's pictures** (`visual-shots/earlier.ts`). It is judged
  for the whole push, by the files that differ between the two commits.
  - A run still going is left going. When it ends, `visual-shots/status` passes its pictures or its
    failure on to the newer commit (`visual-shots/pass-on.ts`).
  - A finished run's pictures are reused by a short run, up to a week later.
  - Either way they stay compared with the main they were built on. So a rebase onto a newer main
    takes them again.
  - Running E2E's first job again takes them again.
  - The screenshot workflow opts in with a `pictures_of` dispatch input. Its reuse job passes that to
    `visual-shots/reuse`, and its concurrency group is `visual-shots-` and the branch's ref.

- **One row for a split screenshot run.** A matrix shows a row per part in a PR's checks. So an
  app can have its PR start the screenshot workflow as a run of its own, with two actions:
  - `visual-shots/start` goes in a job of a `pull_request` workflow that runs none of the PR's
    code. It takes the CI app's token, which needs Actions read and write.
  - `visual-shots/status` is the run's last job, which says how it ended.

  Both say how the run stands on `PR / Visual changes`, the verdict's own row. A taken run stays
  pending there until the review passes it. The review writes no verdict over a failed run, or
  while another run of the commit is under way. Their `context` input is a row for the run alone. It is
  posted only while the branch rule requires it, so a rule without it leaves one row.

  The screenshot workflow then:
  - drops its `pull_request` trigger, and takes `pr` and `merge_sha` as dispatch inputs;
  - checks out `merge_sha`;
  - ends its `run-name` with ` · PR #<number>` (`lib/pr-run.ts`);
  - passes `pr` to `ui-scope`, `visual-coverage` and `visual-shots`;
  - may take a `ui` dispatch input, and then skips `ui-scope` when it's set.

  The starting job can ask `ui-scope` for `screens` and pass it to `visual-shots/start`. That saves
  the run asking the same question again. On "false" the row passes at once, as "No screens taken".
  Ask with `screenshots` naming the screenshot workflow. Pass the run's answer to
  `visual-shots/status` as `screens` too: its `ui` input, else what its `ui-scope` said.

  Dependabot's runs read Dependabot secrets, so the private key goes there too. Name no job of
  the screenshot workflow after the status. Let its autofix stub's `if:` also take a
  `workflow_dispatch` run whose title holds ` · PR #`.
  The CI app is a bot, so the `if:` must not count its starts on `claude/` or `bot/` branches.

- **A status only the CI app can set.** A job that runs a PR's code and writes statuses could
  post any status's name. So a branch rule can name the CI app as their source. That covers
  `Visual Shots (Playwright)` and `PR / Visual changes` (ci#435).
  - The posters and readers follow the rule on their own (`lib/status-source.ts`).
  - `visual-shots/status` and `visual-review/all` take `app-client-id` and `app-private-key`.
  - `visual-shots/start` posts with its `token`, which then needs statuses write too.
  - The app needs "Commit statuses: write", accepted on each installation.
  - The app needs a logo of its own. Without one, its statuses don't name the app, so a
    "Screens approved" tick is cleared.
  - Change the rule last, once the app's workflows pass those inputs.
  - Then rebase open PRs, naming this in the push (`pr-template/rebase.ts`). A re-run uses the
    branch's old workflow files, and Actions' earlier statuses no longer count.

- **A live count in that row** (ci#435). An app's screenshot job writes it through
  `visual-coverage/progress.ts`, a reporter its Playwright config names.
  - The job's test step sets `ROW_CONTEXT` (the row), `ROW_PART` and `ROW_TOKEN`. Name
    `PR / Visual changes` there, so the count shows on the one row.
  - `ROW_TOKEN` is the Actions token, with `statuses: write`, on a PR's run only.
  - The row goes on the run's own commit. So only a run `visual-shots/start` started shows it.
  - Give it only after the branch rule takes the row from the CI app, as above.
- **A crashed screenshot check stops the run**, as it can't pass. The same reporter does it.
  - A crash is an error a check or the layout lint throws. A screen's findings are not.
  - Its own job stops at once and the row turns red. The other jobs stop at their next count.
  - A job yet to start stops as it begins. A search job runs to its end, as it takes no token.
  - Without `ROW_TOKEN` (main, a mockup), only the job that crashed stops.
  - "Re-run failed jobs" runs the crashed and stopped jobs again.

- **No comment** (ci#144): its attach job uploads a result's pictures in one edit, with
  `BOT_PR_TOKEN`. The edit is of the PR's description, or a mockup issue's. The job then writes
  the table with the Actions token. `visual-review/attach.ts`'s header says in what order. That
  one edit runs `PR description` once, which starts visual review once more.
- **`BOT_PR_TOKEN`** needs, on each app:
  - Pull requests write, for a PR's description;
  - Issues write, for a mockup issue's;
  - Contents write, as it turns Dependabot's auto-merge on (`dependabot-merge/enable.ts`), so
    the merge starts main's E2E.

  The review job itself now needs only Contents read. An app's caller may drop its
  `contents: write`.

- **Its job shares PR GIFs' attach group** (`pr-gif-attach-<repo>-<number>`) in the old
  reusable workflow. The one-job callers use their own group (`visual-review-<repo>-<number>`),
  so a minutes-long review never cancels a waiting GIF attach. Each edit re-reads the
  description before writing. Its own upload edit starts one more description run, so
  one more review, which uploads nothing.
- **Upload comments from before ci#144** stay until the cleanup ci#144's plan describes. A PR
  with one and no record uploads once in the new form at its next review. The old comment is
  then hidden.

## Comment-only changes

A change that only rewrites comments skips the slow checks: E2E, visual shots, GIFs and mutation
testing. `comment-only/code.ts` decides, and reads anything it is unsure of as a code change.
To prove a branch changes comments only, run this in its repo:

```sh
node <ci clone>/comment-only/check.ts origin/main
```

## The sync

The sync (ci#109) keeps each app's copies of the files in `sync/manifest.json` byte-identical
to their source here. It uses one `bot/sync-files` PR per app that merges itself once the app's
required checks pass.

- [`.github/workflows/sync-files.yml`](https://github.com/jbhirsh/ci/blob/main/.github/workflows/sync-files.yml)
  says when it runs.
- [`sync/sync.ts`](https://github.com/jbhirsh/ci/blob/main/sync/sync.ts) says what a run does.
- [`sync/manifest.ts`](https://github.com/jbhirsh/ci/blob/main/sync/manifest.ts) says the
  manifest's fields and rules.

Using it:

- **One-time setup (the owner):** this repo's `BOT_PR_TOKEN`. It is a fine-grained token on the
  three apps, and on this repo for the pictures route. It has the permissions
  [`sync/action.yml`](https://github.com/jbhirsh/ci/blob/main/sync/action.yml)'s `token` input
  lists. Without it every run fails at its first step, naming the token, and changes nothing in
  an app.
- **Adding a synced file:** its canonical file here and one entry in `sync/manifest.json`. The
  entry holds its path in the apps, its source here and which apps hold it.
  - `sync/coverage.test.ts` fails a canonical caller or reusable workflow that is neither
    synced nor listed in `unsynced` with a reason.
  - A workflow that runs on `pull_request` or `pull_request_target` carries its
    `autofix.exempt` entry as a `companions` key. The sync sets it in the app's
    `.github/ci.json` in the same commit, never overwriting a key the app holds.
  - Try it before the PR. `node sync/sync.ts dry-run sift ../sift` prints the PR the sync would
    open for that checkout and changes nothing. Each `Against` job's self-test prints the same
    for the app's `main`.
- **A deliberate difference in one app** is a variant: the app's whole file under
  `sync/variants/<app>/`. The entry's `variants` names it with a `why`, which the sync PR
  shows. Change it here like any synced file. An app can't declare its own.
- **Reading a sync PR:** "Sync shared files with jbhirsh/ci", from `bot/sync-files`, one commit
  per file. Its table lists each file: added or updated, its source at the synced commit, the
  lines changed. Then come each variant's `why` and each `ci.json` key it adds. Auto-merge is
  on, bound to the head the sync checked. There is nothing to do unless a run goes red.
- **A run by hand,** from `main`, for one app or all of them. `auto-merge` false opens or
  updates the PR and leaves it, auto-merge off, for a person to merge:

  ```sh
  gh workflow run sync-files.yml --repo jbhirsh/ci -f app=sift
  gh workflow run sync-files.yml --repo jbhirsh/ci -f app=all
  gh workflow run sync-files.yml --repo jbhirsh/ci -f app=sift -f auto-merge=false
  ```

- **When a run goes red,** its log names the app and the cause. Nothing waits. A PR that gets
  stuck later is reported at the next run (a ci change, or one by hand).
  - **An unresolved review thread:** read it and resolve it in the app, as it is never
    auto-resolved. `pr-template/threads.ts` lists, answers and resolves them. CodeQL raises one
    ("unpinned action") once on each newly synced workflow.
  - **`PR / Visual changes` in the app** ("1 screen changed, and this PR merges itself"). The app's
    visual review holds any PR that merges itself when a screen changed. That includes a sync
    PR. fog-and-frontier's first, [#373](https://github.com/jbhirsh/fog-and-frontier/pull/373),
    was one. Look at the PR's table, then merge it or turn its auto-merge off, as the status
    says. If the change is noise, fix the flaky screen in the app.
  - **`PR / Visual changes` waiting for the owner's tick.** Its message is
    `3 screens changed: tick "Screens approved" in the Checklist once you've looked at them`. A
    PR that isn't a bot's and changes a screen fails until that box in its Checklist is ticked
    (`- [ ] **You:** Screens approved`).
    - The owner ticks it after looking at the diff page of the finished screens. The tick is
      the owner's alone. A session's hook refuses a description it sends with the box ticked.
      The session tells the owner when the page is ready.
    - The tick belongs to one head. The first result of any new head opens the box again. So what
      merges is what was approved.
    - A rebase (or "Update branch") keeps the tick when nothing the owner saw changed
      (`visual-review/rebase.ts`). The PR's diff is the same, and so is every changed screen's
      picture, byte for byte, the PR's and main's. The other owner boxes open as after any push.
    - Ticking edits the description, which sets the status again from the head's last result.
      Nothing is downloaded or compared (`find.ts`'s `tickEdit`). A PR that also has a coverage
      hold is reviewed in full. With auto-merge on, the PR then merges by itself.
    - The review adds the box when a screen changed, so nobody writes it by hand. It takes the box
      out when none did. Bot PRs are exempt. Nothing is entered for the mock-check hash any more
      ([ci#243](https://github.com/jbhirsh/ci/issues/243)).
  - **A failed required check:** fix its cause. A synced file's source is fixed here, and the
    next run rebuilds the PR. For a cause in the app, fix it on the app's `main`. Then close
    the sync PR and run the sync by hand, which opens a fresh one from the app's head. Never
    use GitHub's Update branch: the apps' commit check refuses its merge commit.
  - **Blocked, with every check passing and no thread open:** the log names main's rule types.
    The app's branch rule is the place to look.
  - **In conflict with the app's `main`, or behind it where the app requires an up-to-date
    branch:** not a failure. The run rebuilds the branch from the app's head. Each rebuild in
    sift, which requires an up-to-date branch, reruns its hour of checks.
  - **The token:** a missing Workflows permission fails the push, naming it, and changes
    nothing in the app.
- **Holding a sync PR:** make it a draft, or run it by hand with `auto-merge` false. The sync
  leaves a draft without auto-merge until it is marked ready. Closing it holds nothing: the
  next run opens a fresh one while a file still differs.
- **A hand edit in an app** to a synced file is reverted by the next sync PR. Its diff shows
  the revert. To keep it, make it a variant here.

## Pictures from a session

A Claude session can push a branch and dispatch a workflow, but can't upload a file. The
pictures route (`.github/workflows/pictures.yml`, ci#133) attaches a session's own PNGs to an
issue or a PR here. They land as a table between `<!-- pictures:<block> -->` markers. The
workflow's header says how it works and what it trusts.

- **One-time setup (the owner):**
  - a draft PR in this repo whose description may be overwritten
    (`Pictures host (never merge)`);
  - its number in the repository variable `PICTURES_HOST_PR`;
  - `BOT_PR_TOKEN` with Contents, Pull requests and Issues write here.
- **Trust:** the token is only in the Attach job. It runs none of a PR's code or the session's
  files and checks nothing out. That does not guard the token against anyone who can push here.
  It is a plain repository secret, which any workflow on a pushed branch can use.
- **A ci PR target:** dispatch only after the PR's `PR changes` run has finished. It edits the
  same description in its own group. Then read the block back.

1. Shoot GitHub's own page, signed out, cropped to the element. Use ci's Playwright on the
   session's Chrome (`chromium.launch({ executablePath: '/usr/bin/google-chrome' })`). Take a
   402 or 1000 viewport, `colorScheme` light or dark, and
   `page.locator(…).screenshot({ path })`.
2. Before dispatching, put the empty pair where the table belongs, in the target's description.
   A block with no pair lands at the end:

   ```markdown
   <!-- pictures:revisions --><!-- /pictures:revisions -->
   ```

3. Push an orphan `pictures/<name>` branch holding only the PNGs, staged by name. Use a new
   name for each dispatch: the run deletes it by name, and its run is named for it. The name is
   `pictures/` then letters, digits, `_`, `.` and `-`, with no `--` or `..`. Never push to it
   again once dispatched: a later push is deleted with it, unread.

   ```sh
   git worktree add --orphan -b pictures/ci-132-revisions ../pictures-ci-132
   cp before-402.png after-402.png ../pictures-ci-132/
   git -C ../pictures-ci-132 add before-402.png after-402.png
   git -C ../pictures-ci-132 commit -m "Pictures for ci#132"
   git -C ../pictures-ci-132 push origin pictures/ci-132-revisions
   git worktree remove ../pictures-ci-132 && git branch -D pictures/ci-132-revisions
   ```

4. Dispatch it on `main`. `host-pr` left out takes `PICTURES_HOST_PR`. While that is unset, the
   run refuses an empty one, so pass it:
   - a ci target's own number (`-f 'inputs[host-pr]=132'`);
   - for an app's target, any ci PR whose description may be overwritten. The closed trial
     host, [ci#134](https://github.com/jbhirsh/ci/pull/134), is kept for this.

   Ask for the run's id in the answer:

   ```sh
   gh api -X POST repos/jbhirsh/ci/actions/workflows/pictures.yml/dispatches -f ref=main \
     -F return_run_details=true \
     -f 'inputs[branch]=pictures/ci-132-revisions' -f 'inputs[target]=132' \
     -f 'inputs[block]=revisions' \
     -f "inputs[files]=$(printf 'before-402.png | Before (main), phone\nafter-402.png | After, phone')" \
     --jq .workflow_run_id
   ```

   If the answer has no id, find the run by its name, never by "the newest run". (Drop
   `return_run_details` if the API refuses it.) GitHub may not list it the moment the dispatch
   answers. If this read finds nothing, read once more, with no pause. If that finds nothing
   too, stop and report the run's name (`Pictures from <branch>`). Don't loop or dispatch
   again:

   ```sh
   gh run list -R jbhirsh/ci -w pictures.yml -L 100 --json databaseId,displayTitle \
     --jq '.[] | select(.displayTitle == "Pictures from pictures/ci-132-revisions") | .databaseId'
   ```

5. Wait for it to end, then read the description back and check the block:

   ```sh
   gh run watch <run id> -R jbhirsh/ci --exit-status
   gh api repos/jbhirsh/ci/issues/132 --jq .body
   ```

- **Redo:** a failed Attach reruns on the same artifact, within a day (its retention). Use
  `gh api -X POST repos/jbhirsh/ci/actions/runs/<run id>/rerun-failed-jobs`. "Re-run all jobs"
  never works, as Files finds the branch it deleted.
- **A refused input still costs the branch.** Files deletes the branch once its name is
  accepted, whatever it refuses after that. It may refuse an unset `PICTURES_HOST_PR`, a
  mistyped `target` or `block`, a missing path, or a non-picture file. Its log says which with
  a `pictures: …` line.
  - Fix the input, push the pictures again under a new name and dispatch again.
  - A branch name it refuses is never deleted. A run cancelled while pending never started and
    kept its branch.
- **An app's issue or PR:** no app gets a workflow, secret or file. Dispatch with the host PR
  as `target` and a block named for the app's target (`<app>-<n>`, such as `sift-249`). Put the
  empty pair in the app's description, then copy the finished block from the host into it by
  REST:

  ```sh
  gh api repos/jbhirsh/ci/pulls/<host> --jq .body > host.md
  gh api repos/jbhirsh/<app>/issues/<n> --jq .body > app.md
  # take the <!-- pictures:<app>-<n> --> … <!-- /pictures:<app>-<n> --> block from host.md
  # into app.md's empty pair, then:
  gh api -X PATCH repos/jbhirsh/<app>/issues/<n> -F body=@app.md
  ```

- **A plan's mockups (the Plan comment):** the same route, for the option the owner picked.
  Step 1 above doesn't apply: shoot the local mockup, not GitHub's page.
  - Shoot it in the session's Chromium, dark, as the review page shows it. The phone (402) is
    the lead, then the desktop (1000), with light and other views last, in the fold.
  - List the files with captions ("name | caption") in the order they should appear, lead views
    first.
  - Name the block for the repo, issue and step: `plan-<repo>-<issue>-<step>`. The host PR is
    shared, so a name without the repo can collide.
  - Post the Plan comment first (step 7, in `claude-rules/FEATURES.md`), with an empty pair of that block
    under the step. Dispatch with the host PR as `target`. Then copy the finished block from
    the host into the comment's pair by REST. Wrap the other views in a `<details>`:

  ```sh
  gh api repos/jbhirsh/ci/pulls/<host> --jq .body > host.md
  gh api repos/jbhirsh/<repo>/issues/comments/<comment id> --jq .body > plan.md
  # take the <!-- pictures:plan-<repo>-<issue>-<step> --> block from host.md into plan.md's pair, then:
  gh api -X PATCH repos/jbhirsh/<repo>/issues/comments/<comment id> -F body=@plan.md
  ```

## Cancelling a PR's replaced runs

A push replaces a PR's older runs, and a close replaces them all. These cancel them, and each app holds the files.

- **`pr-close.yml` needs no runner.** GitHub applies a `concurrency` group when it queues a job. So
  each of its jobs joins one check's group, and GitHub cancels what the group holds within seconds.
  It reaches only the groups its matrix names. On a push the run itself joins the screenshots'
  group, as their new run is dispatched late. A push of only files no screen is built from starts
  none, so the screenshots go on (Visual review, above).
  - `workflow_run` would show no line on the PR. But its event doesn't name the pushed files, so it
    would cancel those screenshots too. So `cancel-older` deletes the push's finished run instead.
- **`pr-description.yml` cancels its own** on a push, with `cancel-in-progress`.
- **`cancel-older` covers the rest**, from Description Check, once a runner takes that job. Examples
  are CodeQL, a waiting visual review, and a check with no group of its own.

A job with `if: always()` outlasts either one, and still waits for its runner. A cancelled run
wakes its `workflow_run` followers as before.

## Re-running jobs GitHub never started

GitHub sometimes finds no runner for a job (macOS capacity, mostly) and cancels it before it
starts. That holds a merge though nothing failed. sift's synced `rerun-unstarted.yml` waits
for its workflows to finish and runs such jobs again, up to three times. One follow-up waits at a
time, and it covers the ones GitHub dropped. `rerun-unstarted/rerun.ts` says when, and when not.

The job tokens of a repository share 1,000 API requests an hour. So this and `review-when-green.yml`
read Actions runs as the CI app, which has a limit of its own.

It needs the CI app (PR changes, above)
with **Actions read and write**. The app asks for the re-run, so the workflows that wait on the
run see it finish.

## Red PRs

A session watching its PR hears of a failed job or a comment. It hears nothing of a conflict with
main, or of a failed status such as `PR / Visual changes`. So the synced `red-prs.yml` looks at
every open PR every hour, and for conflicts after each merge. It comments on one that conflicts, or
that failed over half an hour ago. `red-prs/alert.ts` says what it passes over, such as a wait for
the owner's tick.

Something new wrong gets a new comment, as an edit wakes nobody. The comment is edited as things are
fixed, and deleted once nothing is wrong. After a merge it reads little of a PR without a conflict.
It reads as the CI app where it can, as a repository's job tokens share 1,000 requests an hour.

## Claude autofix

Claude autofix runs on the Claude Agent SDK too (`autofix/sdk.ts`), signed in as the review is.
Its setting is `"autofix": { "advisor": "opus" }` in `.github/ci.json`. An app's
`claude-autofix.yml` stub passes `bot_token: ${{ secrets.BOT_PR_TOKEN }}` beside the four
federation IDs. The fixer pushes and runs `gh` with that token, so its pushes start the PR's
workflows. It commits as github-actions[bot].

The token needs Contents and Pull requests read and write and Actions read on the app, and no
Workflows permission. It sits in the job that runs a Dependabot bump's npm scripts, which
`pr-gif-attach.yml` keeps it out of. The owner accepted that here (jbhirsh/ci#68). The reason
is that the job held the Claude app's token the same way before autofix left
claude-code-action.
