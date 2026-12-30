import path from 'node:path';
import { defineConfig } from 'vitest/config';

// Node keeps the compiled form of what each test process loads from node_modules, and of each script
// a test starts. TypeScript then loads in half the time, and a script starts in half. Set here, as a
// process reads it when it starts.
process.env.NODE_COMPILE_CACHE ??= path.resolve(import.meta.dirname, 'node_modules/.cache/node-compile');

export default defineConfig({
  test: {
    include: ['**/*.test.ts'],
    // A test that checks nothing fails.
    expect: { requireAssertions: true },
    // Stryker reruns the suite per mutant. On CI, Vitest's GitHub reporter would add a report each time.
    // `env` below only reaches test files, so a Stryker worker reports to the console only.
    ...(process.env.STRYKER_MUTATOR_WORKER === undefined ? {} : { reporters: ['default'] }),
    // .stryker-tmp holds Stryker's sandbox copies of the repo, left behind by
    // an interrupted run: they are not this checkout's tests.
    exclude: ['node_modules/**', '.stryker-tmp/**'],
    // Tests never write to the runner's summary or outputs, or made-up results would show on the
    // run's page. Tests checking them use their own files.
    // No network for git or gh: a mutant once force-pushed sift.
    env: {
      GITHUB_STEP_SUMMARY: '',
      GITHUB_OUTPUT: '',
      GIT_ALLOW_PROTOCOL: 'file',
      HTTPS_PROXY: 'http://127.0.0.1:9',
      https_proxy: 'http://127.0.0.1:9',
      NO_PROXY: 'localhost,127.0.0.1,::1',
      no_proxy: 'localhost,127.0.0.1,::1',
    },
    // Each test file gets its own temp directory, removed at its end: Stryker's per-mutant reruns
    // filled the disk (lib/test-tmpdir.ts).
    setupFiles: ['lib/test-tmpdir.ts', 'lib/test-webkit.ts'],
    // A hang limit, never the success path, as starved runners are slow (ci#127). Stryker's first
    // run is slower still, and times each mutant itself.
    testTimeout: process.env.STRYKER_MUTATOR_WORKER === undefined ? 30_000 : 120_000,
    hookTimeout: process.env.STRYKER_MUTATOR_WORKER === undefined ? 30_000 : 120_000,
    coverage: {
      provider: 'v8',
      include: ['**/*.ts'],
      exclude: ['**/*.test.ts', '*.config.*', 'node_modules/**', 'coverage/**', '.stryker-tmp/**'],
      // Every file on its own, as in the apps.
      thresholds: { perFile: true, lines: 80 },
    },
  },
});
