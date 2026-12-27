import psiModule from '@openmined/psi.js';

import { PsiError } from './errors.js';

/**
 * The factory, typed from what the package actually does rather than from what it declares.
 *
 * `combined_wasm_node.d.ts` says `export default _default`, but the CommonJS build assigns the
 * factory straight to `module.exports` and sets no `default` property and no `__esModule`
 * (checked against the installed 2.0.6). Node therefore binds the ES default import to the
 * factory, which is what the line above gets at run time, while TypeScript models the same import
 * as the exports object and calls it uncallable. The cast is that mismatch, written down once.
 */
const createLibrary = psiModule as unknown as () => Promise<unknown>;

/**
 * The one place `@openmined/psi.js` is named (ADR-002: "the PSI package must be swappable without
 * touching `node`").
 *
 * The types below are this package's own, structural, and deliberately not the library's: the
 * library's published typings reach for a `psi_` module that is not resolvable and for
 * `google-protobuf`'s `jspb`, and importing them would put both in the public type of
 * `PsiParty`. A swapped binding has to satisfy this file and nothing else.
 */

/** A protocol message, as the library hands it over. */
export interface PsiSerialisable {
  serializeBinary(): Uint8Array;
}

export interface PsiClientHandle {
  createRequest(inputs: readonly string[]): PsiSerialisable;
  getIntersectionSize(setup: unknown, response: unknown): number;
  delete(): void;
}

export interface PsiServerHandle {
  createSetupMessage(
    fpr: number,
    numClientInputs: number,
    inputs: readonly string[],
    dataStructure: unknown,
  ): PsiSerialisable;
  processRequest(request: unknown): PsiSerialisable;
  delete(): void;
}

export interface PsiBinding {
  readonly version: string;
  /** `DataStructure::Raw`, resolved once; handing embind an unknown key traps out of bounds. */
  readonly raw: unknown;
  createClient(revealIntersection: boolean): PsiClientHandle;
  createServer(revealIntersection: boolean): PsiServerHandle;
  readRequest(bytes: Uint8Array): unknown;
  readResponse(bytes: Uint8Array): unknown;
  readSetup(bytes: Uint8Array): unknown;
}

interface RawLibrary {
  package: { version: string };
  dataStructure: Record<string, unknown>;
  client?: { createWithNewKey(revealIntersection?: boolean): PsiClientHandle };
  server?: { createWithNewKey(revealIntersection?: boolean): PsiServerHandle };
  request: { deserializeBinary(bytes: Uint8Array): unknown };
  response: { deserializeBinary(bytes: Uint8Array): unknown };
  serverSetup: { deserializeBinary(bytes: Uint8Array): unknown };
}

let binding: Promise<PsiBinding> | undefined;

/**
 * Load the WebAssembly module once per process and keep it.
 *
 * The module is stateless — keys live in the client and server handles, not in it — so sharing it
 * across sessions shares no secret. Loading it per session would pay the instantiation cost on
 * every handshake for nothing.
 */
export function loadPsiBinding(): Promise<PsiBinding> {
  binding ??= instantiate().catch((cause) => {
    // A failed load must not be cached: the next session should try again rather than inherit a
    // rejected promise for the lifetime of the process.
    binding = undefined;
    throw cause;
  });
  return binding;
}

async function instantiate(): Promise<PsiBinding> {
  let library: RawLibrary;
  try {
    // The package is CommonJS with a default export and the workspace does not turn on
    // `esModuleInterop`, so the namespace import is what both the compiler and Node agree on:
    // Node binds `default` to `module.exports`, which is the factory.
    library = (await createLibrary()) as RawLibrary;
  } catch (cause) {
    throw new PsiError('load', 'the WebAssembly module did not instantiate', { cause });
  }

  const client = library.client;
  const server = library.server;
  if (client === undefined || server === undefined) {
    // The Node build ships both wrappers; a browser or worker build may ship one. A node that
    // can only play one half of the protocol must say so at start-up, not mid-session.
    throw new PsiError('load', 'this build of the library carries no client or no server wrapper', {
      context: { client: client !== undefined, server: server !== undefined },
    });
  }

  // Resolved by name, never by index: handing the library a key it does not know gives embind
  // `undefined` and the module traps with an out-of-bounds access rather than raising a type
  // error (measured in SUP-1239).
  const raw = library.dataStructure.Raw;
  if (raw === undefined) {
    throw new PsiError('load', 'the library declares no DataStructure::Raw', {
      context: { declared: Object.keys(library.dataStructure).join(',') },
    });
  }

  return {
    version: library.package.version,
    raw,
    createClient: (revealIntersection) => client.createWithNewKey(revealIntersection),
    createServer: (revealIntersection) => server.createWithNewKey(revealIntersection),
    readRequest: (bytes) => library.request.deserializeBinary(bytes),
    readResponse: (bytes) => library.response.deserializeBinary(bytes),
    readSetup: (bytes) => library.serverSetup.deserializeBinary(bytes),
  };
}
