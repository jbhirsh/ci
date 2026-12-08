// Whether a module is the script `node` was started on, for the guard that holds a script's command
// line: `if (isMain(import.meta.url)) { … }`, so a plain import runs none of it.
//
// `import.meta.url` is the file's real path, while `process.argv[1]` keeps a symlink the script
// was started through, so comparing them raw is false for a symlinked start and the whole command
// line is silently skipped (exit 0). The argv path is resolved first; one that can't be resolved
// (no such file) is compared as it is.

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
