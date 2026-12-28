// A property test with many runs, as several tests of a share each. Each test must finish under its
// limit (test-limits/judge.ts): 100 ms in a unit test, 500 ms in an integration test.

/** The parts of a property, for `it.each`: 1 to `count`. */
export const parts = (count: number) => Array.from({ length: count }, (_, i) => i + 1);
