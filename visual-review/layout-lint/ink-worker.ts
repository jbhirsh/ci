// Reads a capture's ink off the main thread. Decoding a tall 4x picture takes seconds of CPU, which
// would stall other captures.

import { parentPort, workerData } from 'node:worker_threads';
import { withInk } from './capture.ts';
import type { Screen } from './types.ts';

/* v8 ignore start: runs in a worker thread, which the coverage of the test process does not see (capture.test.ts runs it for real) */
const { screen, png } = workerData as { screen: Screen; png: Uint8Array };
parentPort?.postMessage(withInk(screen, Buffer.from(png.buffer, png.byteOffset, png.byteLength)));
/* v8 ignore stop */
