// Conventional Commits (https://www.conventionalcommits.org). Used by .github/workflows/commitlint.yml.
export default {
  extends: ['@commitlint/config-conventional'],
  rules: {
    'type-enum': [2, 'always', ['feat', 'fix', 'perf', 'refactor', 'docs', 'test', 'build', 'ci', 'chore', 'revert', 'security', 'style']],
    'scope-enum': [1, 'always', ['gateway', 'notifier', 'stream-gateway', 'vision-worker', 'ai-brain', 'web', 'mobile', 'supabase',
      'infra', 'k8s', 'compose', 'terraform', 'observability', 'office', 'watchdog', 'contracts', 'docs', 'deps', 'docker', 'ci']],
    'subject-case': [2, 'never', ['start-case', 'pascal-case', 'upper-case']],
    'header-max-length': [2, 'always', 100],
    'body-max-line-length': [1, 'always', 200],
  },
};
