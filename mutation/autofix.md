<!--
The task Claude autofix's scheduled mode (jbhirsh/ci autofix/scheduled) gets
when an app's monthly mutation sweep fails (ci#289), the same in every app:
the app's caller passes `task_from: ci` and `task: mutation/autofix.md`. The
globs a fix may change, and the lines it may never add, are the sweep
report's outputs (mutation/sweep-report.ts); mutation/recheck.ts proves the
fix. Keep what this says a fix may do in step with them.
-->

The monthly mutation sweep (jbhirsh/ci `.github/workflows/mutation-sweep.yml`)
runs Stryker over every file the app's Stryker config (`stryker.config.json`
unless `.github/ci.json`'s `mutation.strykerConfig` names another) mutates,
split into shards. The report above says which of two things went wrong.

**A test failed in Stryker's initial test run** (`## Tests failed in
Stryker's initial test run`). Every shard runs the whole suite once before
it mutates anything, with the files instrumented and per-test coverage on,
so a test that passes under `npm test` can fail there: it leans on timing, on
the order tests run in, on state another test left, or on code it reads as
text. The report quotes Stryker's lines naming the test and what it
expected.

- Reproduce it with Stryker's dry run on the same files:

  ```sh
  npx stryker run --dryRunOnly --mutate "<the shard's files, comma-joined>"
  ```

- Fix the cause: the test's own reliance on what it doesn't control, or a
  real bug in the code. **Never change what a test asserts** to get past it,
  and never skip it.

**The score is under the gate** (`## The score is under the gate`). Add tests
that kill mutants left alive in the report's files (survived, or with no
coverage), in **at most 5 source files** a pass, the ones with the most left
first.

- See a file's mutants with Stryker on it alone:

  ```sh
  npx stryker run --mutate "<file>"
  ```

  (it can exit 1 on the config's break threshold, as one file's score is
  not the whole's) and read `reports/mutation/mutation.json` (or the HTML report) for each
  survivor's line, mutator and replacement.

- Each new test asserts behaviour a person relies on, beside the module
  (`*.test.*`); a property test where the input comes from outside.
- **Never** hide a mutant: no `// Stryker disable` comment, no change to the
  config's `mutate`, `ignore*` keys or thresholds, no file left out. A mutant
  you judge equivalent (no test can tell it apart) goes in the PR's
  description, with its file, line, mutator and why, for the owner to
  decide; leave it alive.

Both kinds:

- A fix may change test files, the source files the report names, and the
  Stryker config (only to fix how it runs, such as a timeout). Anything else
  (a test helper, the test runner's config) is findings, not a fix.
- The recheck job proves the fix, as the section below says: the dry run on
  the failed shards' files, or Stryker on up to 5 of the report's files (the
  ones your change touches, a test file counting for its subject), which
  must leave fewer mutants alive in all and no more in any file, with no
  file's mutants fewer than the sweep found (code taken out doesn't count
  as killed). Either fails if the tests end with fewer `expect(`, `it(` or
  `test(` calls than they had.
- Stryker writes under `reports/` and `.stryker-tmp/`: remove whatever
  `git status` shows there before you finish, or it ships with the fix.
- A failure nothing in the repo explains (a shard timed out, the runner ran
  out of memory, the plan failed) is findings.
