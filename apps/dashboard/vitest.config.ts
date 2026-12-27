import { fileURLToPath } from 'node:url';
import { storybookTest } from '@storybook/addon-vitest/vitest-plugin';
import tailwindcss from '@tailwindcss/vite';
import { playwright } from '@vitest/browser-playwright';
import { defineConfig } from 'vitest/config';

/**
 * Two projects.
 *
 * `unit` is the state the screen is composed from: the projection of a node's
 * documents onto the board contract, in plain Node, with no browser. It is what
 * `pnpm test` runs first and what fails fastest.
 *
 * `storybook` is the design check: every story mounted in a real Chromium through
 * Playwright and checked with axe; `a11y: { test: 'error' }` in the preview turns
 * a serious or critical violation into a failing test rather than a panel nobody
 * opens. Since SUP-1249 it is part of the `test` target rather than a command
 * somebody remembers to run — the stories are the component tests for each state,
 * and a state that stopped rendering should fail the build that broke it.
 */
export default defineConfig({
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  plugins: [tailwindcss()],
  test: {
    projects: [
      {
        // The alias is repeated here on purpose: a project does not inherit the
        // root `resolve`, and a `@/` import that resolved in the editor and not
        // in the runner is a confusing way to find that out.
        resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
        test: {
          name: 'unit',
          environment: 'node',
          include: ['src/**/*.spec.ts'],
        },
      },
      {
        // The whole stand: five real nodes, the production server and a real
        // browser, with a video of it. Its own project because it is the slow
        // one and because it must not run in the same worker as anything else.
        resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
        test: {
          name: 'e2e',
          environment: 'node',
          include: ['e2e/**/*.spec.ts'],
          testTimeout: 180_000,
          hookTimeout: 180_000,
          fileParallelism: false,
        },
      },
      {
        plugins: [storybookTest({ configDir: '.storybook' })],
        test: {
          name: 'storybook',
          browser: {
            enabled: true,
            headless: true,
            provider: playwright(),
            instances: [{ browser: 'chromium' }],
          },
        },
      },
    ],
  },
});
