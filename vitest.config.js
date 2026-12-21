import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    globalSetup: ['test/globalSetup.js'],
    setupFiles: ['test/setup.js'],
    testTimeout: 20000,
    unstubEnvs: true,
    hookTimeout: 60000,
    env: {
      VALIDATOR_THROTTLE: '0',
      COINGECKO_THROTTLE: '0',
      HEALTH_CONCURRENCY: '5',
      MAX_BLOCKS: '5'
    },
    coverage: {
      provider: 'v8',
      include: ['**/*.js'],
      exclude: ['test/**', 'node_modules/**', 'coverage/**', '*.config.*', '*.cjs', 'app.js', '*Worker.js']
    }
  }
})
