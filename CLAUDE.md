# CLAUDE.md

@claude-rules/CLAUDE.md

## This repo

Shared CI tooling for jbhirsh/fog-and-frontier, jbhirsh/sift and jbhirsh/BoardGames. The apps
run `main`, at every CI run, with no version pin: a merge here changes all three at once.
Changing and testing a tool against an app is in `CONTRIBUTING.md`.

- **Never break an app.** A change must work for all three apps as their `main` stands. CI runs
  every tool's self-test (`selftest.ts`, given an app's checkout) against each app. A new
  setting has a default that keeps today's behaviour. A setting is removed only after no app
  uses it.
- **Explain a setting where it's read.** Each `action.yml`'s descriptions and each workflow's
  comments say what it does and why.
- **Runtime dependencies only for a library no app runs.** Scripts run from an app's checkout.
  - A package the app runs itself comes from the app, through `importFromApp` in `lib/app.ts`.
    Examples are Prettier, Playwright, knip, Vite and jscpd.
  - A library only this repo's code imports is in this repo's `dependencies`. Those libraries
    are the Anthropic and MCP SDKs, zod, pixelmatch, pngjs, TypeScript, `@actions/artifact` and
    `@jsquash/webp`. The action that needs
    one installs it from this repo's lockfile. TypeScript is there for `comment-only/` in jobs
    that install nothing of the app's.
  - A bump of one of those reaches all three apps without passing any app's CI. Only this
    repo's tests run, and the self-tests against each app's checkout. Dependabot's `tools`
    group auto-merges once they pass. So a change to them is a change to all three.
  - `devDependencies` are for this repo's tests and type-checking only.
- **TypeScript that Node 24 runs as it is**, by stripping its types: no build, no compiled
  output. A relative import names the `.ts` file: TypeScript also takes `./x.js`, which Node
  then can't find. The only other source is what ESLint loads: `eslint.config.js`, and
  `lint/playwright-typed.js` and `lint/shared.config.js`, which BoardGames' config imports.
  ESLint 10 loads a `.ts` config only through a loader or a flag.
  - An action on the runner's own Node (`job-summary/note`, `sample-load`) first checks that it
    strips types. It warns rather than fails when not.
  - `npm run typecheck` runs TypeScript 7 by path (`@typescript/native`), never bare `tsc`.
    `typescript` is the TypeScript 6 API, with a `tsc` of its own, that typescript-eslint,
    Stryker and the audit's tests load.
- **One composite action per job.** An app's job keeps its `name:` (its required check) and
  calls `jbhirsh/ci/<tool>@main`. A tool that needs several jobs (a matrix) is a reusable
  workflow in `.github/workflows/`. Use one only where no required check depends on its job
  names. Secrets come in as inputs.
- **Node 24 and the latest major of each action**, everywhere.
- **A test beside each module** (`*.test.ts`, Vitest).
- **Stryker runs the tests over instrumented code** (`stryker.config.json`, ci#157). A function
  whose source a test sends into a page (`toString()`, `page.evaluate`) can't run there
  instrumented. So the page gets a binding Node answers, as `gif/overlay.ts` does. Or it gets
  an expression as text, as `job-summary/gif/scenarios/measures.ts` does.
- **Each test file's temp directory is removed when the file ends.** `lib/test-tmpdir.ts`
  points `TMPDIR` at one of its own, so `tmpdir()` needs no cleanup. A child a test starts with
  an env of its own passes `TMPDIR` on. Otherwise what it writes stays in `/tmp`.
