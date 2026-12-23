# Contributing

## Setup

Node 24, then `npm ci`. Nothing here is installed into the apps: they run these tools from
their own checkout, with their own dependencies, and the actions that need this repo's runtime
libraries (the compare actions' pixelmatch and pngjs, the review's Agent SDK) install them
into their own copy of it.

## Changing a tool

Clone this repo beside the apps (`../ci`), change it, and run it against an app before opening
the PR, either the script itself or its self-test:

```bash
APP_ROOT=../BoardGames node <tool>/<script>.ts
```

```bash
node <tool>/selftest.ts ../BoardGames
```

The GIF tool runs as the apps run it, `node gif/cli.ts <scenario>`.

This repo records its job-summary report page the same way (ci#176), from scenarios in
`job-summary/gif/scenarios/`: `node gif/cli.ts job-summary/gif/scenarios/<scenario>.ts`.

The probe runs against a deployment rather than a checkout (`probe/web/run.ts`'s header lists
its inputs; WebKit comes from `npx playwright install --with-deps webkit`):

```bash
APP_ROOT=../BoardGames PROBE_URL=https://<deployment> node probe/web/run.ts
```

Its node driver runs against the app's built server code, so build that first (for BoardGames,
`vercel build`'s `.vercel/output/functions/api/graphql.func/`); `probe/node/run.ts`'s header says what it runs, and the runs see only the
environment variables the app's `probe-node.env` names:

```bash
APP_ROOT=../BoardGames node probe/node/run.ts
```

The checks CI runs: `npm run lint`, `npm run typecheck`, `npm run format:check`,
`npm run test:coverage`.

## Required checks

`Check` (this repo's commit messages, lint, formatting, types, tests at 80% lines per file,
pins and actionlint) and `Against fog-and-frontier`, `Against sift` and `Against BoardGames`
(each tool's self-test against that app's `main`, with its dependencies installed), and
`Description Check` (a PR's description held to the shared shape, as in the apps, including the
Revisions marker pair once a push has moved the PR's head, and a filled row in its current revision;
`.github/workflows/pr-description.yml` and `pr-template/body.ts`'s header say how), and
`Mutation Tests (Stryker)` (this repo's own `mutation/` tool on a PR's scope, as
`mutation/scope.ts` sets it, failing under `stryker.config.json`'s `thresholds.break`; required
once ruleset `main` lists it, ci#157). `.github/workflows/ci.yml` says what the others run.

## The shared Claude rules

`claude-rules/CLAUDE.md`, the rules every repo here follows, exists only here, and no app holds
a copy. Every Claude session loads it from the user rules folder, where
`~/.claude/rules/jbhirsh-ci.md` links to it in a clone of this repo, so a change merged here
applies to every repo's next session:

- **In cloud sessions:** the Default environment's setup script clones this repo beside the
  session's repo and makes the link, fresh for every session.
- **On your computer:** make the link once, from the folder holding your clone of this repo:

  ```bash
  mkdir -p ~/.claude/rules && ln -sfn "$PWD/ci/claude-rules/CLAUDE.md" ~/.claude/rules/jbhirsh-ci.md
  ```

  The link reads the clone as it stands, so pull it to pick up a change.

- **Claude Review** reads the rules from its own checkout of this repo (`review/prompt.md`).
- **The PR description hook** (ci#227) and **the preflight**: `.claude/settings.json`,
  synced into each app from `sync/claude/settings.json`, runs `pr-template/hook.ts` before a
  Claude session's Bash commands, finding the clone through the link above, so a session
  without the link isn't held.
  - It blocks a PR create or a description edit while the description isn't in the shared
    shape.
  - On a `git push` of the branch it runs `pr-template/preflight.ts`: commit messages
    (`commits/check.ts`'s rules), Prettier on the changed files with the app's own, Semgrep as
    CI runs it (pip-installed when missing; a note, not a block, when it can't run) and the live
    description, whose generated parts it writes itself, and the app's own cheap CI checks: its
    `lint`, `typecheck` and `depcruise` scripts, whichever its `package.json` has, and only the unit
    tests that import the changed files (Vitest `related`, Jest `--findRelatedTests`; the full
    suite is CI's), within a minute (the
    browser jobs, mutation tests, evals, build and audit stay with CI). Every problem is listed
    at once. A refspec push (`HEAD:branch`, `branch:branch`) is the same push.
  - It works in the checkout the command works in: the session's directory, then each `cd` and a
    pushing `git -C <dir>`, so a session that starts outside a repo (a project's parent folder)
    is checked too. When GitHub can't be reached the local checks still run.
  - After a Bash command that writes commits (`commit`, `rebase`, `cherry-pick`, `am`, `merge`,
    `pull`, `revert`) the same hook runs with `--after` (a `PostToolUse` entry) and holds the
    commits to `commits/check.ts` at once, so a 73-character subject is amended when written.
  - An app with a `.claude/settings.json` of its own gets this one over it on the sync's next
    PR: add a variant for it in `sync/manifest.json`.

## Claude Review

Claude Review runs on the Claude Agent SDK (`review/sdk.ts`). An app's settings are in
`.github/ci.json` (`review/settings.ts` says what each does), for example:

```json
{ "review": { "advisor": "opus", "skipBots": ["dependabot[bot]"] } }
```

- **Size.** A PR changing more than 200 files a review has to read (lockfiles, images, fonts and
  the app's `review.skip` globs aside) isn't reviewed: the run passes with the reason in its
  summary, since a review that big leaves most files unread and fails after spending
  (`review/size.ts` has the numbers). No setting or label changes it.
- **Payment.** The Max plan's API credit, in the linked Console organization, pays for it;
  it doesn't pay for Claude Code, which is why the review left claude-code-action
  (jbhirsh/ci#68). The review shows each pass's cost in its job summary.
- **Sign-in.** Workload identity federation: the app's stub passes the four IDs and grants
  `id-token: write`. The Console rule matches by CEL, since its subject-prefix match refuses
  GitHub's `repo:<owner>@<id>/<repo>@<id>` subjects:
  `claims.repository_owner_id == "22871808" && claims.repository_owner == "jbhirsh"`, scope
  `workspace:developer`. An API key (`anthropic_api_key`) works instead.
- **Comments.** It posts with the job's own token, as github-actions[bot]. Each inline comment
  ends with `<!-- claude-review -->`, which autofix's review fixer looks for
  (`autofix/threads.ts`).
- **Dependabot.** With `skipBots`, a bump nobody has pushed to isn't reviewed, and auto-merges
  on CI alone: the owner's decision (#68). Once autofix pushes a fix, the PR is reviewed.
- **Subscription first.** Each pass runs on the owner's Claude subscription first, and a pass it
  stops at its usage limit runs once more on the API (federation or the key), so API credit
  pays only for overflow. A pass still stopped fails the check, for every PR; one PR comment
  says which limit and when it resets; re-run the job after then.
- **The subscription token.** Each app keeps `CLAUDE_CODE_OAUTH_TOKEN` (from `claude setup-token`)
  as an Actions secret and as a Dependabot secret, since Dependabot's PRs see only Dependabot
  secrets, and its review stub passes `claude_code_oauth_token: ${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}`.
  Without it every pass runs on the API. A fork's PR gets no secrets and no OIDC token, so its
  review can't sign in and fails.

## PR changes

`pr-changes/` fills each change's title, commit and files in a PR's description (you write only why, in bullets under its empty pair: there is no heading per change), with the line counts as small coloured pictures (ci#79, ci#100). Until the sync from #109 carries the new template into an app, a PR there keeps its numbered `### N.` heading above each pair and the tool writes the title under it, so each change shows twice for a while (intended); a link to an old change-heading anchor has no target in a description written the new way. Each app holds this repo's own `.github/workflows/pr-changes.yml`, which the sync keeps in step (The sync, below). Its workflow is named `PR` and its job `Revision Check`, so a PR's checks list reads `PR / Revision Check`; the description check (`PR / Description Check`), the GIF recording (`PR / Record and Attach GIFs`) and the screens check (`PR / Screens Check`) share the workflow name. Several workflows named `PR` means a `workflow_run` listener for `PR` filters on `github.event.workflow_run.path` (pr-gif-attach.yml's caller and visual-review.yml's do).

- **It runs on `pull_request`**, not `pull_request_target` (GitHub blocks that event in public repositories by default, ci#230), so a same-repo PR runs its own copy of the workflow with `BOT_PR_TOKEN` (the apps' fine-grained token: attaching a file needs a person's token) and a fork's PR gets no secrets. The job checks out and runs nothing from the PR: keep it that way. `pr-changes/action.yml`'s description lists the rules (no checkout, no cache, no PR text in a `run:` line or an expression, the token only on the attach call and the one Revisions edit). A Dependabot run is skipped: its token is read-only and has no secret. A PR with a merge conflict starts no `pull_request` run, so it gets no revision check until the conflict is fixed.
- **Its own concurrency group**, not PR GIFs' attach group (which visual review's attach job shares): GitHub keeps one pending run per group, so sharing would let each cancel the other's pending run.
- **`autofix.exempt`:** the app's `.github/ci.json` needs its entry, or `autofix/check-triggers.ts` fails the app's CI for a `pull_request` or `pull_request_target` workflow it doesn't list: the sync adds it with the file (a companion in `sync/manifest.json`).
- **Revisions:** the same action keeps the description's Revisions block (`pr-changes/revisions.ts`'s header says the grammar and the rules).
  - **When it writes:**
    - A PR with one head gets nothing.
    - A description with no revisions marker at all gets the empty `<!-- pr-changes:revisions -->` pair back when a push moves the head: above the index block, or at the end ahead of a footer rule.
    - Once a push or a force-push moves the head it writes `## Revisions` inside the pair, row 1 for the head the PR opened at and one for each later head.
    - `revisions: "false"` turns it off.
  - **The shape:**
    - Each revision is a collapsible `<details>`, newest first: the newest is `<details open>`, the older ones closed.
    - Its `<summary>` is the head link (the current one bold with a pointer and `(current)`), a compare link to the head before it (`compare <code>old…new</code>`: GitHub drops a link whose whole text is the range), and the tool's note (`Opened`, `rewritten from … (N commits dropped)`).
    - Under it is a table `| What changed | Why |` that the AUTHOR fills: one row for each change, in plain words.
    - The tool never derives a row from a commit, because this repo reworks and squashes commits: it writes one empty row for a revision with none, and keeps every row an author wrote.
    - A table in HTML with set widths, one with three columns, a list and a heading per revision were tried on github.com at 402px and left: the owner found a table of two columns under a label easier to read on a phone.
  - **What an author can type:**
    - A pipe in a cell is written `\|`: a row with other than two cells is written as GitHub reads it (the cells after the second joined into it, or an empty second cell).
    - A tag that would end a block, a cell or the table (`</details>`, `<summary>`, a table's tags) is made harmless (`&lt;`) in what an author or a commit subject wrote.
    - A `(current)` typed after a head link in a row is defused with a zero-width space.
    - Text typed outside the blocks stays below them, in order; text typed in a block stays in it.
    - A summary an author types with a head link of this repo is read as a revision: delete it to remove it.
    - An unclosed code fence inside the block hides the end marker from the check, as it always did: close it.
  - **The size limit:**
    - The block is held to 12,000 characters only by leaving out whole old revisions, oldest first after revision 1 and never the newest, with a line saying how many.
    - A kept revision's rows are never shortened; text typed outside the blocks is never left out, so shorten it if it is what makes the description too long.
  - **Earlier shapes:** the HTML table of ci#132's first push, the two-column Markdown table and the old four-column one are still read and are rewritten as blocks, their Why in the first row's Why cell and their What lines as its What.
  - **The token:** it needs the person's token, as its edit is what makes the description check run again on a description whose current revision names the new head, and an edit by the Actions token starts no workflow.
    - A same-repo PR that needs a row and has no token fails the `PR changes` job (never a required check).
    - A fork's PR only gets a notice, and the check stays red until its author adds the row by hand.
  - **The first write** rebuilds the earlier revisions from the PR's timeline: the head each force-push made, in order.
    - It lists the first and the latest 19 at most, with their true numbers and a line, kept on later pushes, saying how many are not listed.
    - Each has a compare link and a note where GitHub still has the commits, "(commits replaced by a force-push)" where it doesn't, and a note where none of a revision's commits is on the PR any more or GitHub failed to read its range.
    - Revision 1 says `Opened` unless a force-push came before the head it names, and its first row is the goal's first sentence.
  - **What the timeline does not give:**
    - The head a PR opened at once a force-push replaced it (revision 1 is then the first head a force-push made).
    - The heads of plain pushes: one revision covers the commits of several between two force-pushes.
    - A head force-pushed away and never fetched.
    - For a PR whose timeline names no force-push, the only record of the opening head is the push event's `before`, so revision 1 shows the head before the push that first wrote the blocks: after two pushes in quick succession, or when the first push's run failed (no token, say), that is the head between them.
- **The CI app writes the description** when the repository has the `CI_APP_CLIENT_ID` variable (or the older `CI_APP_ID` secret) and the `CI_APP_PRIVATE_KEY` secret (a GitHub App on the owner's account, installed on each repository, with Pull requests and Issues write): `.github/workflows/pr-changes.yml` mints its installation token with `actions/create-github-app-token` and passes it as `write-token`. An edit by an app starts the workflows an edit by the Actions token doesn't, as the person's does, but it spends none of the person's 5,000 calls an hour, which every run in every app shares and which the Revision Check once ran out of. `BOT_PR_TOKEN` is then only for attaching a picture. Without the secrets the workflow behaves as before, with `BOT_PR_TOKEN` writing.
- **`BOT_PR_TOKEN` is spent only on what needs a person.** Visual review names its uploader from the repository's owner (no `gh api user` call) and the GIF attach reads the head and description with the Actions token (`READ_TOKEN`); the token attaches pictures, opens PRs (sync, autofix, README screenshots) and turns on a Dependabot bump's auto-merge, which only a person's token can do.
- **Without a token** (a fork's PR, or no secret) the counts are plain text and the run says why. `BOT_PR_TOKEN` also needs Contents, Pull requests and Issues read and write on this repository to try the tool here.

## Visual coverage

Fails when a web app offers a screen or sheet that its visual run never shoots, and holds a
PR that adds a feature or motion with no GIF, or exceptions the owner hasn't approved ([ci#317](https://github.com/jbhirsh/ci/issues/317), step 2).
It applies to BoardGames and fog-and-frontier through the sync, with no setting.

- **What the app offers** is found in the browser, in WebKit, by `visual-coverage/crawl.ts`:
  every same-origin link, folded to route patterns, and every sheet, menu and dialog opened by a
  control with `aria-haspopup`, `aria-expanded` or `aria-controls`, by role and accessible name, and
  whatever an expanded combobox names in its `aria-controls`, whatever its role (a box's list of
  suggestions). A control named Delete, Remove, Sign out, Discard, Reset or Clear is never
  activated.
- **What is shot** is written by the visual run itself (`record.ts`, one fixture in the app's
  `test`) to `visual-shots/coverage/`, and is data only: a shot counts when its picture exists, and
  pictures are hashed from the picture.
- **A crawl that takes too long** can be shared between machines: a workflow job sets
  `VISUAL_CRAWL_SLICE` to `1/2` (and another to `2/2`) for one visual project. Each crawls the whole
  app and shoots its share of the keys; `visual-shots/join` puts them together.
- **Generated shots.** `coverage.spec.ts` takes a shot of every key the crawl finds, in each theme
  and visual project, through the app's own `adapter.ts` (`generate.ts` says what it holds). So a
  new page or sheet is shot with nothing written; only states the crawl cannot reach (error, empty,
  loading, filled in a particular way) stay handwritten, each with `annotation: { type: 'why',
description: 'error' }`. A pop-up that needs data the device has saved (a name box's list of the
  names a phone remembers) is reached by `saved` in the app's `adapter.ts`, the localStorage
  entries a device that has used the app keeps: the crawl probes each page again with them
  (`crawl.ts`, pass 3), and `generate.ts` shoots what only then opens with them in storage. Every
  other crawl and shot has those keys taken out, so first-visit shots stay as they are.
- **The checks on generated shots** (ci#400). Each shot's page is held to what a handwritten one is:
  axe in every theme, the keyboard walk and reduced motion once a state. The spec fails after its
  last shot, naming each broken one, and a failed spec uploads no shots, as a handwritten failure
  does.
- **The comparison** (`compare.ts`) fails an offered key with no shot, a handwritten shot with no
  `why` or identical to the generated one, and a not-shot exception that CI could shoot. The
  exceptions file is `visual-coverage.json` in the app: `{ "exceptions": { "<key>": "<reason>" } }`.
- **GIFs.** `gif-need.ts` says a PR needs GIFs when it adds a key the crawl finds only on its head
  (against main's crawl, `delta.ts`), or motion in `src/**` (not a colour transition). The PR then
  needs a GIF scenario with its `pr-gif:<scenario>` marker whose source names the new key's dialog
  and route (`gif-check.ts`'s `openedBy`), or the owner's ticked
  `- [ ] **You:** No GIF needed: <reason>` box.
- **New exceptions.** A PR that adds an exception to `visual-coverage.json`, or a handwritten
  scenario, needs the owner's ticked `- [ ] **You:** New exceptions approved` box, so the list of
  what the crawl can't reach never grows quietly.
- **Held by `Visual changes`.** Both are held by the required `Visual changes` status
  (`visual-coverage/pr.ts`, read by `visual-review/review.ts` with the Actions token, as data only),
  never by a check of their own: it fails with what is missing until the box is ticked, and every
  owner box (Screens approved, New exceptions approved, No GIF needed) is opened again by a new
  head. The hook refuses an agent's tick of any of them. A bot's PR has none of these boxes.
- **The job summary** still prints both reports. The coverage report fails the visual job on a finding, for every
  app at once; the GIF step in the summary never fails it.

Run the report by hand from an app's checkout with
`node <ci clone>/visual-coverage/cli.ts report visual-shots`.

## Visual review

Each app holds two synced callers (`sync/callers/visual-review.yml`, run when its screenshot workflow or the GIF bot finishes, and `sync/callers/pr-screens.yml`, run on a description edit or an auto-merge change, which is the row a PR shows: `PR / Screens Check`). Both run one action, `visual-review/all`, in one job: find the reviews the event calls for, review each, and put its table in the description. The reusable `.github/workflows/visual-review.yml` is what the apps called before ci#230 and stays until no app does.

- **One row for a split screenshot run.** A matrix shows a row per part in a PR's checks, so an app can have its PR start the screenshot workflow as a run of its own instead: `visual-shots/start` (in a job of a `pull_request` workflow that runs none of the PR's code, with the CI app's token, which needs Actions read and write) and `visual-shots/status` (the run's last job, which sets the one commit status). That workflow drops its `pull_request` trigger, takes `pr` and `merge_sha` as dispatch inputs, checks out `merge_sha`, ends its `run-name` with ` · PR #<number>` (`lib/pr-run.ts`), and passes `pr` to `ui-scope`, `visual-coverage` and `visual-shots`. Dependabot's runs read Dependabot secrets, so the private key goes there too. Name no job of that workflow after the status, and let its autofix stub's `if:` also take a `workflow_dispatch` run whose title holds ` · PR #`.
- **No comment** (ci#144): its attach job uploads a result's pictures in one edit of the PR's description, or a mockup issue's, with `BOT_PR_TOKEN`, then writes the table with the Actions token (`visual-review/attach.ts`'s header says in what order). That one edit runs `PR changes` and `PR description` once; visual review skips it.
- **`BOT_PR_TOKEN`** needs Pull requests write for a PR's description and Issues write for a mockup issue's, on each app, and Contents write too: it turns Dependabot's auto-merge on (`dependabot-merge/enable.ts`), so the merge starts main's E2E. The review job itself now needs only Contents read; an app's caller may drop its `contents: write`.
- **Its job shares PR GIFs' attach group** (`pr-gif-attach-<repo>-<number>`) in the old reusable workflow; the one-job callers use their own group (`visual-review-<repo>-<number>`) so a minutes-long review never cancels a waiting GIF attach, and each edit re-reads the description before writing. Its own upload edit starts one more `PR / Screens Check` run on the PR (find turns it away as an own edit).
- **Upload comments from before ci#144** stay until the cleanup ci#144's plan describes: a PR with one and no record uploads once in the new form at its next review, and the old comment is hidden.

## The sync

The sync (ci#109) keeps each app's copies of the files in `sync/manifest.json` byte-identical
to their source here, through one `bot/sync-files` PR per app that merges itself once the
app's required checks pass.
[`.github/workflows/sync-files.yml`](https://github.com/jbhirsh/ci/blob/main/.github/workflows/sync-files.yml)
says when it runs, [`sync/sync.ts`](https://github.com/jbhirsh/ci/blob/main/sync/sync.ts) what a run does and
[`sync/manifest.ts`](https://github.com/jbhirsh/ci/blob/main/sync/manifest.ts) the manifest's fields and rules.

- **One-time setup (the owner):** this repo's `BOT_PR_TOKEN`, a fine-grained token on the
  three apps (and on this repo, for the pictures route), with the permissions
  [`sync/action.yml`](https://github.com/jbhirsh/ci/blob/main/sync/action.yml)'s `token` input lists.
  Without it every run fails at its first step, naming the token, and changes nothing in an
  app.
- **Adding a synced file:** its canonical file here and one entry in `sync/manifest.json`
  (its path in the apps, its source here, which apps hold it).
  - `sync/coverage.test.ts` fails a canonical caller or reusable workflow that is neither
    synced nor listed in `unsynced` with a reason.
  - A workflow that runs on `pull_request` or `pull_request_target` carries its
    `autofix.exempt` entry as a `companions` key: the sync sets it in the app's
    `.github/ci.json` in the same commit, never overwriting a key the app holds.
  - Try it before the PR: `node sync/sync.ts dry-run sift ../sift` prints the PR the sync
    would open for that checkout and changes nothing; each `Against` job's self-test prints
    the same for the app's `main`.
- **A deliberate difference in one app** is a variant: the app's whole file under
  `sync/variants/<app>/`, named in the entry's `variants` with a `why`, which the sync PR
  shows. Change it here like any synced file. An app can't declare its own.
- **Reading a sync PR:** "Sync shared files with jbhirsh/ci", from `bot/sync-files`, one
  commit per file. Its table lists each file (added or updated, its source at the synced
  commit, the lines changed), then each variant's `why` and each `ci.json` key it adds.
  Auto-merge is on, bound to the head the sync checked. There is nothing to do unless a run
  goes red.
- **A run by hand,** from `main`, for one app or all of them; `auto-merge` false opens or
  updates the PR and leaves it, auto-merge off, for a person to merge:

  ```sh
  gh workflow run sync-files.yml --repo jbhirsh/ci -f app=sift
  gh workflow run sync-files.yml --repo jbhirsh/ci -f app=all
  gh workflow run sync-files.yml --repo jbhirsh/ci -f app=sift -f auto-merge=false
  ```

- **When a run goes red,** its log names the app and the cause; nothing waits, and a PR that
  gets stuck later is reported at the next run (a ci change, or one by hand).
  - **An unresolved review thread:** read it and resolve it in the app (`pr-template/threads.ts`
    lists, answers and resolves them); never auto-resolved.
    CodeQL raises one ("unpinned action") once on each newly synced workflow.
  - **`Visual changes` in the app** ("1 screen changed, and this PR merges itself"): the
    app's visual review holds any PR that merges itself when a screen changed, a sync PR too
    (fog-and-frontier's first, [#373](https://github.com/jbhirsh/fog-and-frontier/pull/373)).
    Look at the PR's table, then merge it or turn its auto-merge off, as the status says. If
    the change is noise, fix the flaky screen in the app.
  - **`Visual changes` waiting for the owner's tick** ("3 screens changed: tick "Screens
    approved" in the Checklist once you've looked at them"): a PR that isn't a bot's and
    changes a screen fails until its Checklist's `- [ ] **You:** Screens approved` box is
    ticked. The owner ticks it after looking at the diff page of the finished screens, and
    the tick is the owner's alone: a session's hook refuses a description it sends with the box
    ticked, and the session tells the owner when the page is ready. The tick belongs to one
    head: the first result of any new head (a push, a rebase, "Update branch") opens the box
    again, so what merges is what was approved. Ticking edits the description, which re-runs
    the check; with auto-merge on, the PR then merges by itself. A PR whose description has
    no such box fails with "add the "Screens approved" box to the Checklist". Bot PRs are
    exempt. Nothing is entered for the mock-check hash any more
    ([ci#243](https://github.com/jbhirsh/ci/issues/243)).
  - **A failed required check:** fix its cause. A synced file's source is fixed here, and the
    next run rebuilds the PR. For a cause in the app, fix it on the app's `main`, then close
    the sync PR and run the sync by hand, which opens a fresh one from the app's head (never
    GitHub's Update branch: the apps' commit check refuses its merge commit).
  - **Blocked, with every check passing and no thread open:** the log names main's rule
    types; the app's branch rule is the place to look.
  - **In conflict with the app's `main`, or behind it where the app requires an up-to-date
    branch:** not a failure; the run rebuilds the branch from the app's head. Each rebuild in
    sift, which requires an up-to-date branch, reruns its hour of checks.
  - **The token:** a missing Workflows permission fails the push, naming it, and changes
    nothing in the app.
- **Holding a sync PR:** make it a draft (the sync leaves a draft without auto-merge until it
  is marked ready), or run it by hand with `auto-merge` false. Closing it holds nothing: the
  next run opens a fresh one while a file still differs.
- **A hand edit in an app** to a synced file is reverted by the next sync PR, as a visible
  diff. To keep it, make it a variant here.

## Pictures from a session

A Claude session can push a branch and dispatch a workflow, but can't upload a file. The
pictures route (`.github/workflows/pictures.yml`, ci#133) attaches a session's own PNGs to an
issue or a PR here, as a table between `<!-- pictures:<block> -->` markers; the workflow's
header says how it works and what it trusts.

- **One-time setup (the owner):** a draft PR in this repo whose description may be overwritten
  (`Pictures host (never merge)`), its number in the repository variable `PICTURES_HOST_PR`, and
  `BOT_PR_TOKEN` with Contents, Pull requests and Issues write here.
- **Trust:** the token is only in the Attach job, which runs none of a PR's code or the
  session's files and checks nothing out. That does not guard the token against anyone who can
  push here: it is a plain repository secret, which any workflow on a pushed branch can use.
- **A ci PR target:** dispatch only after the PR's `PR changes` run has finished (it edits the
  same description in its own group), then read the block back.

1. Shoot GitHub's own page, signed out, cropped to the element: ci's Playwright on the
   session's Chrome (`chromium.launch({ executablePath: '/usr/bin/google-chrome' })`, a 402 or
   1000 viewport, `colorScheme` light or dark, `page.locator(…).screenshot({ path })`).
2. Put the empty pair where the table belongs, in the target's description, before dispatching
   (a block with no pair lands at the end):

   ```markdown
   <!-- pictures:revisions --><!-- /pictures:revisions -->
   ```

3. Push an orphan `pictures/<name>` branch holding only the PNGs, staged by name. Use a new name
   for each dispatch (`pictures/` then letters, digits, `_`, `.` and `-`, no `--` or `..`): the
   run deletes it by name, and its run is named for it. Never push to it again once dispatched:
   a later push is deleted with it, unread.

   ```sh
   git worktree add --orphan -b pictures/ci-132-revisions ../pictures-ci-132
   cp before-402.png after-402.png ../pictures-ci-132/
   git -C ../pictures-ci-132 add before-402.png after-402.png
   git -C ../pictures-ci-132 commit -m "Pictures for ci#132"
   git -C ../pictures-ci-132 push origin pictures/ci-132-revisions
   git worktree remove ../pictures-ci-132 && git branch -D pictures/ci-132-revisions
   ```

4. Dispatch it on `main`. `host-pr` left out takes `PICTURES_HOST_PR`; while that is unset, the
   run refuses an empty one, so pass it: a ci target's own number (`-f 'inputs[host-pr]=132'`),
   or for an app's target any ci PR whose description may be overwritten, such as
   [ci#134](https://github.com/jbhirsh/ci/pull/134), the closed trial host kept for this. Ask for
   the run's id in the answer:

   ```sh
   gh api -X POST repos/jbhirsh/ci/actions/workflows/pictures.yml/dispatches -f ref=main \
     -F return_run_details=true \
     -f 'inputs[branch]=pictures/ci-132-revisions' -f 'inputs[target]=132' \
     -f 'inputs[block]=revisions' \
     -f "inputs[files]=$(printf 'before-402.png | Before (main), phone\nafter-402.png | After, phone')" \
     --jq .workflow_run_id
   ```

   If the answer has no id (or the API refuses `return_run_details`: drop it), find the run by
   its name, never by "the newest run". GitHub may not list it the moment the dispatch answers:
   if this read finds nothing, read once more, with no pause, and if that finds nothing too,
   stop and report the run's name (`Pictures from <branch>`) rather than loop or dispatch again:

   ```sh
   gh run list -R jbhirsh/ci -w pictures.yml -L 100 --json databaseId,displayTitle \
     --jq '.[] | select(.displayTitle == "Pictures from pictures/ci-132-revisions") | .databaseId'
   ```

5. Wait for it to end, then read the description back and check the block:

   ```sh
   gh run watch <run id> -R jbhirsh/ci --exit-status
   gh api repos/jbhirsh/ci/issues/132 --jq .body
   ```

- **Redo:** a failed Attach reruns on the same artifact, within a day (its retention)
  (`gh api -X POST repos/jbhirsh/ci/actions/runs/<run id>/rerun-failed-jobs`); "Re-run all
  jobs" never works, as Files finds the branch it deleted.
- **A refused input still costs the branch.** Files deletes the branch once its name is
  accepted, whatever it refuses after that (an unset `PICTURES_HOST_PR`, a mistyped `target` or
  `block`, a missing path, a file that isn't a picture), and its log says which with a
  `pictures: …` line. Fix the input, push the pictures again under a new name and dispatch
  again. A branch name it refuses is never deleted, and a run cancelled while pending never
  started and kept its branch.
- **An app's issue or PR:** no app gets a workflow, secret or file. Dispatch with the host PR as
  `target` and a block named for the app's target (`<app>-<n>`, such as `sift-249`), put the empty pair in the app's
  description, then copy the finished block from the host into it by REST:

  ```sh
  gh api repos/jbhirsh/ci/pulls/<host> --jq .body > host.md
  gh api repos/jbhirsh/<app>/issues/<n> --jq .body > app.md
  # take the <!-- pictures:<app>-<n> --> … <!-- /pictures:<app>-<n> --> block from host.md
  # into app.md's empty pair, then:
  gh api -X PATCH repos/jbhirsh/<app>/issues/<n> -F body=@app.md
  ```

- **A plan's mockups (the Plan comment):** the same route, for the option the owner picked,
  but step 1 above doesn't apply: shoot the local mockup, not GitHub's page.
  - Shoot it in the session's Chromium, dark, as the review page shows it: the phone (402) as
    the lead, then the desktop (1000), light and other views last, in the fold.
  - List the files with captions ("name | caption") in the order they should appear, lead
    views first.
  - Name the block for the repo, issue and step, `plan-<repo>-<issue>-<step>`: the host PR
    is shared, so a name without the repo can collide.
  - The Plan comment (step 7 of the shared rules) is posted first, with an empty pair of that
    block under the step. Dispatch with the host PR as `target`, then copy the finished block
    from the host into the comment's pair by REST, wrapping the other views in a `<details>`:

  ```sh
  gh api repos/jbhirsh/ci/pulls/<host> --jq .body > host.md
  gh api repos/jbhirsh/<repo>/issues/comments/<comment id> --jq .body > plan.md
  # take the <!-- pictures:plan-<repo>-<issue>-<step> --> block from host.md into plan.md's pair, then:
  gh api -X PATCH repos/jbhirsh/<repo>/issues/comments/<comment id> -F body=@plan.md
  ```

## Re-running jobs GitHub never started

GitHub sometimes finds no runner for a job (macOS capacity, mostly) and cancels it before it
starts, which holds a merge though nothing failed. Each app's synced `rerun-unstarted.yml` waits
for its workflows to finish and runs such jobs again, up to three times (`rerun-unstarted/rerun.ts` says when,
and when not). It needs the CI app (PR changes, above) with **Actions read and write**: the app
asks for the re-run, so the workflows that wait on the run see it finish.

## Claude autofix

Claude autofix runs on the Claude Agent SDK too (`autofix/sdk.ts`), signed in as the review
is, with `"autofix": { "advisor": "opus" }` in `.github/ci.json`. An app's
`claude-autofix.yml` stub passes `bot_token: ${{ secrets.BOT_PR_TOKEN }}` beside the four
federation IDs. The fixer pushes and runs `gh` with that token, so its pushes start the PR's
workflows; it commits as github-actions[bot]. The token needs Contents and Pull requests read
and write and Actions read on the app, and no Workflows permission. It sits in the job that
runs a Dependabot bump's npm scripts, which `pr-gif-attach.yml` keeps it out of: the owner
accepted that here (jbhirsh/ci#68), as the job held the Claude app's token the same way before
autofix left claude-code-action.
