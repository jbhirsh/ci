// Claude Review's settings: the `review` key of the app's `.github/ci.json`, read from the base
// branch (config.ts says why).
//
//   "review": {
//     "instructions": ".github/claude-review.md",
//     "skip": ["src/gql/**"],
//     "engine": "sdk",
//     "advisor": "opus",
//     "skipBots": ["dependabot[bot]"]
//   }
//
// CLI: `node settings.ts`, run from the app's checkout, with CONFIG_REF
// (where to read them, `origin/<base>`). Step outputs `advisor` and
// `skip_bots` (one per line), for action.yml's steps.

import { setOutput } from '../lib/actions.ts';
import { appRoot } from '../lib/app.ts';
import { advisorSetting, checkEngine, loadConfig, onlyKnownKeys, readAppFile, stringList } from './config.ts';
import { isMain } from '../lib/entry.ts';

// instructions: app Markdown guide, verbatim in prompt; ask nothing app checks already decide. skip: uncounted
// generated globs. engine: "sdk" only, ignored (jbhirsh/ci#68). advisor: hard-call model. skipBots:
// skip bot-only PRs (autofix pushes reviewed).
export type ReviewSettings = {
  /** the guide's path, if the app names one */
  instructions: string | null;
  /** the guide's text ('' without one) */
  guide: string;
  skip: string[];
  /** the advisor model, if any */
  advisor: string | null;
  skipBots: string[];
};

export function reviewSettings(where: { root: string; ref?: string }): ReviewSettings {
  const section = loadConfig('review', where);
  onlyKnownKeys('review', section, ['instructions', 'skip', 'engine', 'advisor', 'skipBots']);
  const skip = stringList('review.skip', section.skip, []);
  checkEngine('review.engine', section.engine);
  const advisor = advisorSetting('review.advisor', section.advisor);
  const skipBots = stringList('review.skipBots', section.skipBots, []);
  const rest = { skip, advisor, skipBots };
  const { instructions } = section;
  if (instructions === undefined) return { instructions: null, guide: '', ...rest };
  if (typeof instructions !== 'string' || instructions.trim() === '') {
    throw new Error('.github/ci.json: "review.instructions" must be a file path');
  }
  const guide = readAppFile(instructions, where);
  if (guide === null) {
    throw new Error(
      `.github/ci.json: "review.instructions" names ${instructions}, which ${where.ref ?? 'the checkout'} doesn't hold`,
    );
  }
  return { instructions, guide: guide.trim(), ...rest };
}

if (isMain(import.meta.url)) {
  const settings = reviewSettings({ root: appRoot(), ref: process.env.CONFIG_REF || undefined });
  setOutput('advisor', settings.advisor ?? '');
  setOutput('skip_bots', settings.skipBots.join('\n'));
}
