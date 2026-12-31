import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

import { installedVersion, STANDARD_LIBRARIES, standardLibraryVersions } from './installed-version.js';

/**
 * The library versions the standards table names (ADR-010 §9, SUP-1387).
 *
 * The one claim worth testing is that these are read from the **installed**
 * package and not from a constant: a standards table is a table about honesty,
 * and a hard-coded version is a fact about the day somebody typed it. So each
 * expectation here is the version in the manifest of the workspace package that
 * declares the dependency — if a bump moves one and not the other, this fails,
 * which is exactly what it is for.
 *
 * It also pins the three resolution faults ADR-010's own recipe
 * (`require('<package>/package.json')`) runs into in this repository, because
 * each one would otherwise show up as a silently missing version on a screen:
 * pnpm's layout, a package that does not export its manifest, and a package
 * whose exported manifest is a `{"type":"module"}` stub.
 */
const declaredIn = (workspacePackage: string, dependency: string): string => {
  const manifest = createRequire(import.meta.url)(`${workspacePackage}/package.json`) as {
    dependencies?: Record<string, string>;
  };
  const range = manifest.dependencies?.[dependency];
  expect(range, `${workspacePackage} declares ${dependency}`).toBeDefined();
  return (range ?? '').replace(/^[\^~]/, '');
};

describe('the version of a library this node actually loaded', () => {
  it('reads every one of the four the standards table names', () => {
    const versions = standardLibraryVersions();

    for (const [library, version] of Object.entries(versions)) {
      expect(version, library).toMatch(/^\d+\.\d+\.\d+/);
    }
  });

  it('reads Cedar from the package that declares it, through a subpath it does export', () => {
    // `@cedar-policy/cedar-wasm` exports no `./package.json` at all, and nothing
    // in `apps/node` depends on it: `packages/boundary` does.
    expect(installedVersion(STANDARD_LIBRARIES.cedar)).toBe(
      declaredIn('@cohort-agent/boundary', '@cedar-policy/cedar-wasm'),
    );
  });

  it('reads the A2A SDK, which `packages/schemas` pins and `apps/node` does not depend on', () => {
    expect(installedVersion(STANDARD_LIBRARIES.a2a)).toBe(declaredIn('@cohort-agent/schemas', '@a2a-js/sdk'));
  });

  it('reads the MCP SDK past the `{"type":"module"}` stub its own exports resolve to', () => {
    expect(installedVersion(STANDARD_LIBRARIES.mcp)).toBe(
      declaredIn('@cohort-agent/node', '@modelcontextprotocol/sdk'),
    );
  });

  it('reads the OpenTelemetry SDK the receipts are written with', () => {
    const version = installedVersion(STANDARD_LIBRARIES.otel);

    // A caret range, so the installed version is the one the lockfile resolved
    // and not the floor the manifest names — the shape is what can be asserted.
    expect(version).toMatch(/^2\.\d+\.\d+/);
  });

  it('is null for a library that is not installed, so the row shows no version at all', () => {
    expect(installedVersion({ name: '@cohort-agent/not-a-package' })).toBeNull();
    expect(installedVersion({ name: '@a2a-js/sdk', from: '@cohort-agent/not-a-package' })).toBeNull();
  });
});
