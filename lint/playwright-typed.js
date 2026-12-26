// The Playwright files' lint that needs types. A forgotten `await` fails, such as on `page.goto`
// (playwright.dev's best practices). `playwright/missing-playwright-await` only sees `expect` and
// `test.step`.
//
// The sync puts this file at an app's root as eslint.playwright.js. Edit it in jbhirsh/ci, never
// in an app. The app's eslint.config.js adds it after the block that registers typescript-eslint:
//
//   import playwrightTyped from './eslint.playwright.js';
//   export default [..., playwrightTyped];

// A flat config block for an app's Playwright files.
export default {
  files: [
    'e2e/**/*.ts',
    'tests/visual/**/*.ts',
    'playwright.config.ts',
    // The PR GIFs' scripts drive Playwright too.
    'scripts/gif-setup.ts',
    'scripts/gif-scenarios/**/*.ts',
  ],
  languageOptions: { parserOptions: { projectService: true } },
  rules: {
    /** @type {'error'} */
    '@typescript-eslint/no-floating-promises': 'error',
  },
};
