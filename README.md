# ci

Shared CI tooling for [fog-and-frontier](https://github.com/jbhirsh/fog-and-frontier),
[sift](https://github.com/jbhirsh/sift) and
[BoardGames](https://github.com/jbhirsh/BoardGames). It is one place for the checks, reviews
and bots all three run. So a fix or a new check lands in every app at once.

## How it works

The apps follow `main`. Each app's workflow keeps its own job, so its required check keeps its
name. The job calls a composite action here at `@main`. A change merged here reaches all three
on their next run, with no PR in any of them.

That's why every PR here is tested against all three apps, as their `main` stands, before it
can merge. Each tool reads its settings from the app's `.github/ci.json`, one key per tool. So
the apps share the code and keep their own choices.

GitHub reads a few files only from an app itself: its PR template, the callers of the PR tools.
They are kept here too. The sync (`sync/`) carries a change to them into each app as one PR.
That PR merges itself once the app's checks pass.

## What it gives the apps

- **AI review and repair.** Claude Review reads every changed file of every PR and checks it
  against the app's conventions (`review/`). Claude autofix fixes CI failures and review
  threads on bots' PRs (`autofix/`). Both run on the [Claude Agent
  SDK](https://code.claude.com/docs/en/agent-sdk/overview). The review uses the owner's Claude
  subscription first, then API credit, and has no shell (`review/sdk.ts`). Autofix uses API credit
  only.
- **Tests that test the tests.** A test that passes whatever the code does fails here. Mutation
  testing with [StrykerJS](https://stryker-mutator.io) covers the lines a PR changed, with a
  weekly sweep of everything (`mutation/`).
- **Gates no linter has.**
  - Commit messages (`commits/`).
  - Version pins and type-coverage ignores without a reason (`pins/`).
  - Long sentences and asides in docs, comments, issues, plans, PRs and app text (`prose/`).
  - Source files the coverage gate doesn't measure, with no reason (`unmeasured/`).
  - A PR description out of the shared shape (`pr-template/`).
  - Secrets ([gitleaks](https://gitleaks.io), `gitleaks/`).
  - Static analysis ([Semgrep](https://semgrep.dev), `semgrep/`).
- **Pictures of every change.**
  - Before/after GIFs for a PR (`gif/`). They are recorded and attached to its description on
    their own whenever a push changes a GIF scenario.
  - Each PR's screenshots compared with main's, as an inline before/after table in its
    description (`visual-review/`). `visual-shots/` runs in the app's screenshot job. The
    attach job uploads the pictures straight into the description, with no comment. `describe/`
    places each screen under its change.
  - A `PR / Visual changes` status that holds a screen change until the owner ticks its Checklist's
    "Screens approved" box. It also holds a bot's self-merging PR when a screen changed.
  - README screenshots that refresh themselves (`readme-screenshots/`).
  - A CI run's pictures attached to an issue or a PR, so a plan's mockups reach its issue
    (`pictures/`).
  - A Claude session's own pictures, pushed to a branch and attached by a dispatched workflow
    (`pictures.yml`).
  - Each change's title, commit and files, written under its empty marker pair in a PR's
    description (`pr-changes/`).
- **Reports that remember.** Each job gets a summary, a report page on GitHub Pages and one PR
  comment (`job-summary/`). They compare the run with recent ones to show what got slower or
  flaky.
- **How fast each deployment answers.** A probe loads an app's pages on every deployment in
  WebKit (`probe/`). It reads each API response's `Server-Timing` phases, cold and warm, and each page's first contentful paint. They
  go into one results file and a table in the job summary. Its node driver (`probe/node/`)
  times an app's built server code as a cold start in fresh Node processes. It names the
  imports that cost it.
- **Upkeep on autopilot.**
  - A weekly audit of dead code, duplication and broken links that keeps one issue per check
    (`audit/`).
  - A comment on a PR that conflicts with main or stays red, which wakes its session
    (`red-prs/`).
  - Dependabot PRs that merge themselves once green (`dependabot-merge/`).
  - The shared Claude rules every repo here follows, kept here once (`claude-rules/`). Every
    Claude session loads them, in every repo. The new feature flow is read when one starts.

Everything is TypeScript that Node 24 runs as it is, by stripping its types, with no build. A
tool runs from the app's checkout and uses the app's own packages. So it tests with the
versions the app ships.

The one exception is the libraries no app runs itself. Those are the Anthropic and MCP SDKs,
zod, TypeScript, `@actions/artifact`, `@jsquash/webp`, and the screenshot comparison's
pixelmatch and pngjs. They are this repo's only runtime dependencies, installed by the actions
that need them.

Working on it: `CONTRIBUTING.md`.
