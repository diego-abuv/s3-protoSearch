import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.js'],
    pool: 'forks',
    coverage: {
      provider: 'v8',
      include: ['src/**/*.js'],
      // Meta do SCOPE.md: 90% em tudo. Hoje: statements ~89%, branches ~82%,
      // functions ~90%, lines ~91%. Os thresholds sobem conforme a cobertura
      // melhora; nunca abaixar para fazer um commit passar.
      thresholds: {
        statements: 89,
        branches: 81,
        functions: 89,
        lines: 90,
      },
    },
  },
});
