// The lint every repo holds (ci#613). The file sync copies this to an app's root, as
// eslint.shared.config.js. A rule changes here, never in an app's copy. A repo's eslint.config.js
// loads it first, then adds rules for its own tools. It sets no parser: the typed rules need each
// repo to say where its TypeScript projects are (`languageOptions.parserOptions`).
import js from '@eslint/js';
import comments from '@eslint-community/eslint-plugin-eslint-comments';
import jsdoc from 'eslint-plugin-jsdoc';
import sonarjs from 'eslint-plugin-sonarjs';
import tseslint from 'typescript-eslint';

/** The files that are tests or test code. They may use `!`, run longer, and check what can't be false. */
const TESTS = [
  '**/*.{test,spec}.{js,mjs,cjs,ts,tsx}',
  '**/__tests__/**',
  'e2e/**',
  'test-fixtures/**',
  '**/test-*.ts',
  '**/fixture.ts',
  '**/selftest.ts',
  'review/testApp.ts',
];

const JS = ['**/*.{js,mjs,cjs}'];
const TS = ['**/*.{ts,tsx}'];

/** Rules from sonarjs that each catch a mistake, not a style. */
const MISTAKES = [
  'array-callback-without-return',
  'for-loop-increment-sign',
  'index-of-compare-to-positive-number',
  'inverted-assertion-arguments',
  'no-all-duplicated-branches',
  'no-associative-arrays',
  'no-collection-size-mischeck',
  'no-dead-store',
  'no-duplicated-branches',
  'no-element-overwrite',
  'no-empty-collection',
  'no-equals-in-for-termination',
  'no-extra-arguments',
  'no-gratuitous-expressions',
  'no-identical-conditions',
  'no-identical-expressions',
  'no-identical-functions',
  'no-ignored-return',
  'no-in-misuse',
  'no-incorrect-string-concat',
  'no-redundant-assignments',
  'no-redundant-jump',
  'no-same-argument-assert',
  'no-unthrown-error',
  'no-unused-collection',
  'no-use-of-empty-return-value',
  'non-existent-operator',
  'null-dereference',
  'values-not-convertible-to-numbers',
];

/** Code lines a file may hold, blank and comment lines aside. */
const maxLines = (/** @type {number} */ max) =>
  /** @type {const} */ (['error', { max, skipBlankLines: true, skipComments: true }]);

/**
 * JSDoc is checked where written and never demanded. A tag names a real parameter and parses.
 * TypeScript's types stay in the signature.
 */
const JSDOC_OPTIONAL = Object.fromEntries(
  [
    'require-jsdoc',
    'require-next-type',
    'require-param',
    'require-param-description',
    'require-property',
    'require-property-description',
    'require-returns',
    'require-returns-description',
    'require-throws-type',
    'require-yields',
    'require-yields-type',
    // Blank lines between tags are layout, not accuracy.
    'tag-lines',
  ].map((rule) => [`jsdoc/${rule}`, 'off']),
);

/** The typed rules, for the TypeScript files alone. */
const typed = [...tseslint.configs.strict, ...tseslint.configs.recommendedTypeChecked].map((config) => ({
  ...config,
  files: TS,
}));

export default /** @type {import('eslint').Linter.Config[]} */ ([
  { ...js.configs.recommended, files: [...JS, ...TS] },
  ...typed,
  {
    files: TS,
    rules: {
      '@typescript-eslint/no-deprecated': 'error',
      '@typescript-eslint/no-unnecessary-condition': 'error',
      '@typescript-eslint/switch-exhaustiveness-check': ['error', { considerDefaultExhaustiveForUnions: true }],
    },
  },
  { ...jsdoc.configs['flat/recommended-error'], files: JS },
  { ...jsdoc.configs['flat/recommended-typescript-error'], files: TS },
  { files: [...JS, ...TS], rules: JSDOC_OPTIONAL },
  {
    files: [...JS, ...TS],
    plugins: { sonarjs, '@eslint-community/eslint-comments': comments },
    rules: {
      // No inline `eslint-disable`: an exception is a file's block in the repo's config, seen in review.
      '@eslint-community/eslint-comments/no-use': 'error',
      'max-lines': maxLines(600),
      'max-params': ['error', 5],
      'sonarjs/cognitive-complexity': ['error', 15],
      'sonarjs/super-linear-regex': 'error',
      ...Object.fromEntries(MISTAKES.map((rule) => [`sonarjs/${rule}`, 'error'])),
    },
  },
  {
    files: TESTS,
    rules: {
      'max-lines': maxLines(1000),
      '@typescript-eslint/no-non-null-assertion': 'off',
      '@typescript-eslint/no-unnecessary-condition': 'off',
    },
  },
]);
