/**
 * Holds the picture for whoever watches a GIF: the one pause a scenario may take (ci#58). It waits for
 * nothing. To wait for the app, wait for what it shows.
 */
export const hold = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
