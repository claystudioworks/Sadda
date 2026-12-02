import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactPlugin from 'eslint-plugin-react';
import reactHooksPlugin from 'eslint-plugin-react-hooks';
import globals from 'globals';

export default tseslint.config(
  {
    ignores: ['dist/**', 'node_modules/**', 'src-tauri/target/**'],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.{ts,tsx}'],
    plugins: { react: reactPlugin, 'react-hooks': reactHooksPlugin },
    languageOptions: {
      parserOptions: { ecmaFeatures: { jsx: true } },
      globals: { ...globals.browser },
    },
    rules: {
      ...reactPlugin.configs.recommended.rules,
      // Classic stable hooks rules only — the v7 compiler-powered bundle
      // flags intentional render-time ref mirrors used across the player.
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      'react/react-in-jsx-scope': 'off',
      'react/prop-types': 'off',
      // Copy contains apostrophes/quotes by design (EN+AR strings).
      'react/no-unescaped-entities': 'warn',
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-unused-vars': [
        'warn',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      'no-empty': ['warn', { allowEmptyCatch: true }],
    },
    settings: { react: { version: 'detect' } },
  },
  {
    // Data-fetching rule: remote reads go through useCachedData + dataCache;
    // Supabase writes go through saddaCloud.ts. Raw fetch() is only allowed
    // inside services/ (single-purpose modules that own one upstream API) and
    // utils/ (low-level web fallbacks for the Rust proxy bridge).
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/{services,utils}/**'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "CallExpression[callee.name='fetch']",
          message:
            'Remote reads must go via useCachedData + dataCache (or a service in services/). Raw fetch() in components/hooks is forbidden.',
        },
      ],
    },
  },
  {
    // Hard ban in UI code (also catches `fetch` passed as a callback/global).
    files: ['src/{components,hooks,context}/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-globals': [
        'error',
        {
          name: 'fetch',
          message:
            'No raw fetch() outside services/. Use useCachedData + dataCache for reads, saddaCloud.ts for Supabase writes.',
        },
      ],
    },
  },
  {
    // Service worker: browser + worker globals (self, caches).
    files: ['src/**/*.js'],
    languageOptions: {
      globals: { ...globals.browser, ...globals.serviceworker },
    },
  },
);
