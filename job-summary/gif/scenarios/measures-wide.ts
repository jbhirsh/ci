// measures.ts at 1000 px, where lanes lay numbers in one row and the waterfall
// widens.

import measures from './measures.ts';
import type { Scenario } from '../../../gif/cli.ts';

export default {
  ...measures,
  viewport: { width: 1000, height: 800 },
} satisfies Scenario;
