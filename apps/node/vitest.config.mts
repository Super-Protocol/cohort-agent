import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

const rootDir = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  // NestJS resolves a constructor dependency from the `design:paramtypes`
  // metadata TypeScript emits for a decorated class. esbuild, which vitest uses
  // by default, does not emit it — a controller would be constructed with
  // `undefined` for every injected service, and the failure reads as a bug in
  // the service. The services name their dependencies with `@Inject` as well,
  // but the transform is SWC here so the container behaves under test the way it
  // behaves in the image, which is how swarm-cloud configures its NestJS projects.
  plugins: [
    swc.vite({
      jsc: {
        parser: { syntax: 'typescript', decorators: true, dynamicImport: true },
        transform: { legacyDecorator: true, decoratorMetadata: true },
        target: 'es2022',
      },
      module: { type: 'es6' },
      sourceMaps: true,
    }),
  ],
  esbuild: false,
  root: rootDir,
  test: {
    name: '@cohort-agent/node',
    environment: 'node',
    globals: true,
    passWithNoTests: true,
    include: ['src/**/*.spec.ts', 'src/**/*.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 120_000,
  },
});
