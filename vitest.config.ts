import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const source = (name: string): string =>
  fileURLToPath(new URL(`./packages/${name}/src/index.ts`, import.meta.url))

export default defineConfig({
  resolve: {
    // Tests run against the sources, not against a `dist/` that may predate the change under test.
    alias: {
      '@cohort-agent/schemas': source('schemas'),
      '@cohort-agent/egress': source('egress'),
      '@cohort-agent/receipts': source('receipts'),
    },
  },
  test: {
    include: ['packages/*/test/**/*.test.ts'],
    environment: 'node',
    globals: false,
  },
})
