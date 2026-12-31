import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

/**
 * The version of a library this process actually loaded (ADR-010 §9).
 *
 * The standards table says what this node is *running* of each standard, so the
 * version has to come from the installed package rather than from a constant
 * somebody updates with the dependency — a hard-coded `4.16.0` is a fact about
 * the day it was typed, and the one place a wrong version is worse than no
 * version is a table about honesty.
 *
 * ## Why this is not one `require('<package>/package.json')`
 *
 * That is what ADR-010 §9 writes, and it does not work in this repository for
 * three different reasons at once:
 *
 * - **pnpm's layout.** Only declared dependencies are reachable from a package's
 *   own directory, so `apps/node` cannot resolve `@cedar-policy/cedar-wasm` at
 *   all — it is `@cohort-agent/boundary` that depends on it. Each lookup
 *   therefore starts from the workspace package that declares the dependency.
 * - **`exports` without `./package.json`.** `@cedar-policy/cedar-wasm` and
 *   `@a2a-js/sdk` do not export their manifest, and Node refuses a subpath a
 *   package does not list.
 * - **A manifest that is not the package's.** `@modelcontextprotocol/sdk`
 *   exports a `./package.json` that resolves to a `{"type":"module"}` stub with
 *   no version in it.
 *
 * So the entry the code imports is resolved, and the nearest manifest above it
 * whose `name` matches is read. A failure at any step is `null` — the row then
 * shows the facts it does have and no version, which is what "never a default"
 * means on this surface.
 */
export interface InstalledPackage {
  /** The package name, as its own manifest spells it. */
  name: string;
  /**
   * The workspace package that declares the dependency, e.g.
   * `@cohort-agent/boundary`. Absent where this one declares it itself.
   */
  from?: string;
  /** The specifier that package imports, where it is not the bare name. */
  specifier?: string;
}

/** How deep a manifest may sit above a resolved entry point before the search gives up. */
const SEARCH_DEPTH = 8;

export function installedVersion(target: InstalledPackage, from: string = import.meta.url): string | null {
  try {
    const own = createRequire(from);
    // Workspace packages all export `./package.json`; this is the hop that gets
    // us into the dependency graph of whichever one declares the library.
    const declaring = target.from === undefined ? own : createRequire(own.resolve(`${target.from}/package.json`));
    const entry = declaring.resolve(target.specifier ?? target.name);
    return versionNear(entry, target.name);
  } catch {
    // A library this node cannot locate has no version to report. Not a warning:
    // on a node that loaded the library and only hid its manifest behind
    // `exports`, nothing is wrong with the deployment (see the class comment).
    return null;
  }
}

/** The nearest manifest above a resolved file that actually belongs to the package. */
function versionNear(entry: string, name: string): string | null {
  let directory = dirname(entry);
  for (let depth = 0; depth < SEARCH_DEPTH; depth += 1) {
    const manifest = join(directory, 'package.json');
    if (existsSync(manifest)) {
      const read: unknown = JSON.parse(readFileSync(manifest, 'utf8'));
      const { name: found, version } = read as { name?: unknown; version?: unknown };
      // The name is checked rather than assumed: a package may ship nested
      // `package.json` files that only set `type`, and a bundler's stub would
      // otherwise be read as the library's own manifest.
      if (found === name && typeof version === 'string' && version !== '') return version;
    }
    const up = dirname(directory);
    if (up === directory) break;
    directory = up;
  }
  return null;
}

/**
 * The four libraries the standards table names, and where each is declared.
 *
 * In one table because a version is read once per process and a standards row
 * must not be able to name a different library than the code imports: the
 * specifier here is the specifier the source imports, verbatim.
 */
export const STANDARD_LIBRARIES = {
  /** `packages/boundary` compiles and evaluates with the nodejs build. */
  cedar: {
    name: '@cedar-policy/cedar-wasm',
    from: '@cohort-agent/boundary',
    specifier: '@cedar-policy/cedar-wasm/nodejs',
  },
  /** The tracer and the signing span processor of `packages/receipts`. */
  otel: { name: '@opentelemetry/sdk-trace-base', from: '@cohort-agent/receipts' },
  /** The A2A types and the DataPart discipline of `packages/schemas`. */
  a2a: { name: '@a2a-js/sdk', from: '@cohort-agent/schemas' },
  /** This node's own MCP client for the records server — declared here. */
  mcp: { name: '@modelcontextprotocol/sdk', specifier: '@modelcontextprotocol/sdk/client/index.js' },
} as const satisfies Record<string, InstalledPackage>;

export type StandardLibrary = keyof typeof STANDARD_LIBRARIES;

/**
 * Every library version, read once.
 *
 * Read at start on a deployment (the facts service asks for it in its
 * constructor), so a console read is never waiting on a file system.
 */
export function standardLibraryVersions(from: string = import.meta.url): Record<StandardLibrary, string | null> {
  return {
    cedar: installedVersion(STANDARD_LIBRARIES.cedar, from),
    otel: installedVersion(STANDARD_LIBRARIES.otel, from),
    a2a: installedVersion(STANDARD_LIBRARIES.a2a, from),
    mcp: installedVersion(STANDARD_LIBRARIES.mcp, from),
  };
}
