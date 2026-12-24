// Whether a module is the script `node` started, guarding command lines:
// `if (isMain(import.meta.url))`. argv[1] keeps symlinks where import.meta.url doesn't, so it is
// resolved, or the command line would silently skip.

import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function isMain(moduleUrl: string, argv1 = process.argv[1]): boolean {
  if (!argv1) return false;
  let real = argv1;
  try {
    real = realpathSync(argv1);
  } catch {
    // compared as given
  }
  return moduleUrl === pathToFileURL(real).href;
}
