<!--
The task Claude autofix's scheduled mode (jbhirsh/ci autofix/scheduled) gets
when an app's monthly mutation sweep fails (ci#289), the same in every app:
the app's caller passes `task_from: ci` and `task: mutation/autofix.md`. The
globs a fix may change, and the lines it may never add, are the sweep report's
outputs (mutation/sweep-report.ts); mutation/recheck.ts proves the fix. Keep
what this says a fix may do in step with them. -->

The monthly mutation sweep (jbhirsh/ci `.github/workflows/mutation-sweep.yml`)
runs Stryker over every file the app's Stryker config mutates, split into
shards. That config is `stryker.config.json` unless `.github/ci.json`'s
`mutation.strykerConfig` names another. The report above says which of two
things went wrong.

**A test failed in Stryker's initial test run**
(`## Tests failed in Stryker's initial test run`). Every shard runs the whole
suite once before it mutates anything, with the files instrumented and
per-test coverage on. So a test that passes under `npm test` can fail there.
Such a test leans on timing, on the order tests run in, or on state another
test left. Or it leans on code it reads as text. The report quotes Stryker's
lines naming the test and what it expected.

- Reproduce it with Stryker's dry run on the same files:

  ```sh
  npx stryker run --dryRunOnly --mutate "<the shard's files, comma-joined>"
  ```

- Fix the cause: the test's own reliance on what it doesn't control, or a real
  bug in the code. **Never change what a test asserts** to get past it, and
  never skip it.

**The score is under the gate** (`## The score is under the gate`). Add tests
that kill mutants left alive (survived, or with no coverage) in the report's
files. Take **at most 5 source files** a pass, the ones with the most left
first.

- See a file's mutants with Stryker on it alone:

  ```sh
  npx stryker run --mutate "<file>"
  ```

  It can exit 1 on the config's break threshold, as one file's score is not
  the whole's. Then read `reports/mutation/mutation.json` (or the HTML report)
  for each survivor's line, mutator and replacement.

- Each new test asserts behaviour a person relies on, beside the module
  (`*.test.*`). It is a property test where the input comes from outside.
- **Never** hide a mutant:
  - no `// Stryker disable` comment;
  - no change to the config's `mutate`, `ignore*` keys or thresholds;
  - no file left out.
- A mutant you judge equivalent (no test can tell it apart) goes in the PR's
  description. The owner decides on it. Give its file, line, mutator and why,
  and leave it alive.

Both kinds:

- A fix may change test files and the source files the report names. It may
  change the Stryker config only to fix how it runs, such as a timeout.
  Anything else (a test helper, the test runner's config) is findings, not a
  fix.
- The recheck job proves the fix, as the section below says. It runs one of
  two things:
  - the dry run on the failed shards' files;
  - Stryker on up to 5 of the report's files, the ones your change touches. A
    test file counts for its subject, and for the parts a split subject passes
    on (`export * from './x-….ts'` in `x.ts`). The run must leave fewer mutants
    alive in all, and no more in any file. No file may have fewer mutants than
    the sweep found (code taken out doesn't count as killed).

  Either run fails if the tests end with fewer `expect(`, `it(` or `test(`
  calls than they had.

- Stryker writes under `reports/` and `.stryker-tmp/`: remove whatever
  `git status` shows there before you finish, or it ships with the fix.
- A failure nothing in the repo explains is findings. Examples: a shard timed
  out, the runner ran out of memory, the plan failed.
