import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.js'],
    setupFiles: ['test/setup.js'],
    pool: 'forks',
    coverage: {
      provider: 'v8',
      include: ['src/**/*.js'],
      // server.js e so o bootstrap (sobe o processo); nao entra na conta.
      exclude: ['src/server.js'],
      // Meta do SCOPE.md: 90% em tudo. Hoje: statements ~99%, branches ~98%,
      // functions ~96%, lines ~99%. Nunca abaixar para fazer um commit passar.
      thresholds: {
        statements: 90,
        branches: 90,
        functions: 90,
        lines: 90,
      },
    },
  },
});
