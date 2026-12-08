import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist', 'shots', 'test-results', 'playwright-report', '.scratch', '.bench'] },
  js.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    extends: [...tseslint.configs.strictTypeChecked, ...tseslint.configs.stylisticTypeChecked],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      // Numbers in template strings are fine: sizes and counts are most of
      // what the panel prints.
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
      '@typescript-eslint/consistent-type-definitions': 'off',
      '@typescript-eslint/no-confusing-void-expression': ['error', { ignoreArrowShorthand: true }],
      '@typescript-eslint/no-misused-promises': [
        'error',
        { checksVoidReturn: { attributes: false } },
      ],
    },
  },
  {
    // The model, the readers, the tiler and the QR encoder index typed
    // arrays and bytes by offsets they have just computed. With noUncheckedIndexedAccess
    // every such read is `number | undefined`, and a `!` is the honest way
    // to say the index is in range.
    files: [
      'src/data/**/*.ts',
      'src/map/tiler.ts',
      'src/map/leaves.ts',
      'src/share/qr.ts',
      'tests/unit/**/*.ts',
    ],
    rules: { '@typescript-eslint/no-non-null-assertion': 'off' },
  },
  {
    // node:test's test() returns a promise that the runner waits for, and
    // what a test reads back is typed more loosely than it is.
    files: ['tests/unit/**/*.ts'],
    rules: {
      '@typescript-eslint/no-floating-promises': 'off',
      '@typescript-eslint/no-unnecessary-condition': 'off',
    },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: { globals: globals.browser },
  },
  {
    files: ['scripts/**/*.mjs', '*.config.{js,ts}', 'tests/**/*.ts'],
    languageOptions: { globals: globals.node },
  },
  {
    // It has functions that run in the page.
    files: ['scripts/perf.mjs', 'scripts/bench.mjs', 'scripts/blob.mjs', 'scripts/social.mjs'],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
);
