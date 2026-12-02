// https://docs.expo.dev/guides/using-eslint/
const { defineConfig } = require('eslint/config');
const expoConfig = require('eslint-config-expo/flat');

module.exports = defineConfig([
  expoConfig,
  {
    ignores: ['node_modules/*', '.expo/*', 'coverage/*', 'dist/*', 'ios/*', 'android/*'],
  },
  {
    files: ['**/*.ts', '**/*.tsx'],
    rules: {
      'no-console': ['warn', { allow: ['warn', 'error'] }],
      'no-restricted-syntax': [
        'error',
        { selector: "MemberExpression[object.name='AsyncStorage'][property.name='setItem'] Literal[value=/token|password|secret/i]", message: 'Never store secrets in AsyncStorage; use expo-secure-store.' },
      ],
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', destructuredArrayIgnorePattern: '^_' }],
    },
  },
  {
    // Zod schema + inferred type intentionally share a name (value/type namespaces).
    files: ['src/api/types.ts'],
    rules: { '@typescript-eslint/no-redeclare': 'off' },
  },
]);
