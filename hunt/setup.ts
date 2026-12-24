import { mkdirSync } from 'node:fs';

// Each test file's process writes what Playwright did to a file of its own.
const dir = process.env.PW_LOGS;
if (dir !== undefined) {
  mkdirSync(dir, { recursive: true });
  process.env.DEBUG_FILE = `${dir}/${process.pid}.log`;
}
