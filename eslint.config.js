import globals from 'globals';
import shared from './lint/shared.config.js';

/** The JavaScript ESLint loads: this config and what it imports. A .ts one needs jiti or a flag. */
const JS = ['**/*.js'];
/** The TypeScript files Node runs by stripping their types. */
const TS = ['**/*.ts'];

const NO_TIMERS = 'No fixed-time waits in the probe: wait on the event (waitForResponse, finished(), goto) instead.';

export default [
  { ignores: ['node_modules/', 'coverage/', 'reports/', '.stryker-tmp/'] },
  // The rules every repo holds (ci#613).
  ...shared,
  {
    files: TS,
    // Code is read with its stricter project, which tests are left out of.
    languageOptions: {
      parserOptions: {
        project: ['./tsconfig.code.json', './tsconfig.json'],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // Destructured fields are named in the type, so tags needn't repeat them.
      'jsdoc/check-param-names': ['error', { checkDestructured: false }],
    },
  },
  { files: ['**/*.cjs'], languageOptions: { sourceType: 'commonjs' } },
  { languageOptions: { globals: { ...globals.node } } },
  {
    files: [...JS, ...TS],
    rules: {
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
