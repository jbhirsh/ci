/**
 * Architecture rules (dependency-cruiser). The apps run these scripts from their own checkouts, so
 * a cycle or a test import would reach all three.
 *
 * CommonJS (.cjs) because the package is "type": "module" and dependency-cruiser loads its config
 * via require().
 */
const TESTS = '(\\.test\\.ts$|(^|/)test-[^/]*\\.ts$|(^|/)fixtures/|(^|/)selftest\\.ts$|^review/testApp\\.ts$)';

module.exports = {
  forbidden: [
    {
      name: 'no-circular',
      severity: 'error',
      comment: 'Circular dependencies make modules impossible to reason about or test in isolation.',
      from: {},
      to: { circular: true },
    },
    {
      name: 'no-test-imports',
      severity: 'error',
      comment: 'Live code may not import test code.',
      from: { pathNot: TESTS },
      to: { path: TESTS },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: { path: '^(coverage|reports|\\.stryker-tmp)/' },
    tsConfig: { fileName: 'tsconfig.json' },
    tsPreCompilationDeps: true,
  },
};
