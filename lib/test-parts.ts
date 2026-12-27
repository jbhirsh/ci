// A property test with many runs, as several tests of a share each. Each test must finish under
// 500 ms.

/** The parts of a property, for `it.each`: 1 to `count`. */
export const parts = (count: number) => Array.from({ length: count }, (_, i) => i + 1);
