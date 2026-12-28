// What the unit and integration tests of recheck share.

/** A file's counts, as a sweep's report leaves them. */
export const f = (file: string, survived: number, noCoverage = 0, valid = 5) => ({
  file,
  survived,
  noCoverage,
  valid,
  score: null,
});
