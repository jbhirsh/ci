import js from '@eslint/js';
import jsdoc from 'eslint-plugin-jsdoc';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import playwrightTyped from './lint/playwright-typed.js';

/** The JavaScript ESLint loads: this config and what it imports. A .ts one needs jiti or a flag. */
const JS = ['**/*.js'];
/** The TypeScript files Node runs by stripping their types. */
const TS = ['**/*.ts'];

const NO_TIMERS = 'No fixed-time waits in the probe: wait on the event (waitForResponse, finished(), goto) instead.';

export default [
  { ignores: ['node_modules/', 'coverage/', 'reports/', '.stryker-tmp/'] },
  js.configs.recommended,
  // Plain JavaScript: types live in JSDoc and TypeScript checks them (checkJs).
  { ...jsdoc.configs['flat/recommended'], files: JS },
  // TypeScript: typescript-eslint's `typescript` is the TS 6 alias, as TS 7 has
  // none. Its rules replace core ones that misread types. Types live in code,
  // so JSDoc tags carry none.
  ...tseslint.configs.recommended.map((config) => ({ ...config, files: TS })),
  { ...jsdoc.configs['flat/recommended-typescript'], files: TS },
  {
    files: TS,
    rules: {
      // Destructured fields are named in the type, so tags needn't repeat them.
      'jsdoc/check-param-names': ['warn', { checkDestructured: false }],
    },
  },
  // A forgotten `await` fails here too: this repo drives Playwright as a library. The block is
  // the one BoardGames holds for its Playwright files, over every TypeScript file here.
  { ...playwrightTyped, files: TS },
  { files: ['**/*.cjs'], languageOptions: { sourceType: 'commonjs' } },
  { languageOptions: { globals: { ...globals.node } } },
  {
    files: [...JS, ...TS],
    rules: {
      'jsdoc/require-jsdoc': 'off',
      'jsdoc/require-param': 'off',
      'jsdoc/require-param-description': 'off',
      'jsdoc/require-returns': 'off',
      'jsdoc/require-returns-description': 'off',
      'jsdoc/require-property-description': 'off',
      // A blank line between a block's description and its tags, as the apps write them.
      'jsdoc/tag-lines': ['warn', 'any', { startLines: 1 }],
    },
  },
  // The probe never waits on a timer (ci#58, ci#151): fixed waits are flaky or
  // wasteful. `timeout` is only a hang limit. Includes tests.
  {
    files: ['probe/**/*.ts'],
    rules: {
      'no-restricted-globals': [
        'error',
        ...['setTimeout', 'setInterval'].map((name) => ({ name, message: NO_TIMERS })),
      ],
      'no-restricted-properties': [
        'error',
        { property: 'waitForTimeout', message: NO_TIMERS },
        { object: 'globalThis', property: 'setTimeout', message: NO_TIMERS },
        { object: 'globalThis', property: 'setInterval', message: NO_TIMERS },
      ],
      // `import('node:timers/promises')`, which no-restricted-imports doesn't read.
      'no-restricted-syntax': [
        'error',
        {
          selector: 'ImportExpression[source.value=/^(node:)?timers(\\u002Fpromises)?$/]',
          message: NO_TIMERS,
        },
      ],
      'no-restricted-imports': [
        'error',
        {
          paths: ['node:timers', 'node:timers/promises', 'timers', 'timers/promises'].map((name) => ({
            name,
            message: NO_TIMERS,
          })),
        },
      ],
    },
  },
];
