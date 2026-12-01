import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';

const config = [
  ...nextVitals,
  ...nextTs,
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      'no-console': ['error', { allow: ['warn', 'error'] }],
      'react/jsx-no-target-blank': 'error',
    },
  },
  {
    ignores: ['.next/**', 'node_modules/**', 'public/mockServiceWorker.js', 'public/sw.js', 'playwright-report/**', 'test-results/**', 'next-env.d.ts', 'src/lib/api/generated.ts'],
  },
];

export default config;
