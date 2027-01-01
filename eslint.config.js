import js from '@eslint/js';
import globals from 'globals';

export default [
  js.configs.recommended,
  { files: ['server/**', 'tests/**', '*.js'], languageOptions: { globals: globals.node } },
  { files: ['web/**'], languageOptions: { globals: globals.browser } },
];
