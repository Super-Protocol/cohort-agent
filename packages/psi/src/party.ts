import { PsiError } from './errors.js';
import { packFrames, unpackFrames } from './frames.js';
import { checkInputs } from './inputs.js';
import { loadPsiBinding, type PsiBinding, type PsiClientHandle } from './library.js';
import { assertSetSizesWithinLimit, DEFAULT_FPR } from './limits.js';

/**
 * The private-set-intersection party: one interface over the configuration SUP-1239 measured and
 * architecture 5.4 fixes — `@openmined/psi.js` in cardinality mode with `DataStructure::Raw`,
 * ECDH-PSI over NIST P-256, a client key that lives exactly as long as the session.
 *
 * The protocol is two messages. Round 1 is the client's set blinded under its session key; round 2
 * is the server's setup message and its response, framed together. The client then learns one
 * number, the cardinality of the intersection, and the server learns nothing at all: it sorts its
 * response (`psi_server.cpp`, v2.0.6) so no match can be mapped back to a client item, and it
 * refuses a request whose `revealIntersection` flag disagrees with its own.
 */

export const PSI_PROTOCOL = 'ecdh-psi-p256';
export const PSI_LIBRARY = '@openmined/psi.js';
export const PSI_DATA_STRUCTURE = 'raw';

/**
 * How many messages the protocol is, as the paragraph above states it.
 *
 * Exported because a screen reports progress through the exchange (SUP-1249) and
 * the number has to come from the code that runs it rather than from the screen:
 * a dashboard that knew "two" on its own would keep saying two after this file
 * stopped being true.
 */
export const PSI_ROUNDS = 2;

/** What a receipt records about the protocol. No value from the session is in here. */
export interface PsiSessionFacts {
  readonly protocol: typeof PSI_PROTOCOL;
  readonly library: typeof PSI_LIBRARY;
  readonly libraryVersion: string;
  readonly dataStructure: typeof PSI_DATA_STRUCTURE;
  /** Always false. `psi-cardinality` in the boundary model is exactly this flag. */
  readonly revealIntersection: false;
}

export interface PsiParty {
  readonly facts: PsiSessionFacts;
  /** This party's own input count. Public in every candidate protocol (architecture 5.4). */
  readonly inputSize: number;
  /** Release the key and the native handle. Idempotent; a closed party refuses every call. */
  close(): void;
}

export interface PsiClientParty extends PsiParty {
  /** Round 1, once per session: this party's set blinded under a key created for this session. */
  createRound1(): Uint8Array;
  /** Round 2 from the server, as a cardinality. The only thing this party learns. */
  readCardinality(round2: Uint8Array): number;
}

export interface PsiServerParty extends PsiParty {
  /** Round 2: the setup message precomputed at session start, with the response to round 1. */
  createRound2(round1: Uint8Array): Uint8Array;
}

export interface PsiPartyOptions {
  /** This party's identifiers, already hashed: lower-case sha-256 hex, all distinct. */
  readonly inputs: readonly string[];
  /**
   * The peer's set size, if the session declared one. Sizes are public, so this is not a
   * disclosure; it is what lets the guard refuse an over-large session before either side spends
   * a key on it.
   */
  readonly peerSetSize?: number;
  /** The library's false-positive rate. `Raw` ignores it; the guard does not. */
  readonly fpr?: number;
}

/**
 * The client half: the party that learns the cardinality.
 *
 * The key is created here and never leaves this object. Upstream's SECURITY.md is explicit that a
 * reused client key lets the server watch members join and leave the client's set across runs, so
 * there is no constructor that takes one: a session is a key (architecture 5.4, "a fresh client
 * key per session").
 */
export async function createPsiClient(options: PsiPartyOptions): Promise<PsiClientParty> {
  const inputs = checkInputs(options.inputs, 'client');
  const fpr = options.fpr ?? DEFAULT_FPR;
  assertSetSizesWithinLimit({ client: inputs.length, server: options.peerSetSize ?? 0 }, fpr);

  const binding = await loadPsiBinding();
  const handle = create('client', () => binding.createClient(false));
  const facts = factsOf(binding);

  let round1Sent = false;
  let closed = false;
  const open = (step: 'round-1' | 'cardinality'): PsiClientHandle => {
    if (closed) throw new PsiError('state', 'this client was closed', { context: { step } });
    return handle;
  };

  return {
    facts,
    inputSize: inputs.length,
    createRound1(): Uint8Array {
      const client = open('round-1');
      if (round1Sent) {
        throw new PsiError('state', 'round 1 was already sent; a session is one request under one key');
      }
      round1Sent = true;
      return serialise('round-1', () => client.createRequest(inputs));
    },
    readCardinality(round2: Uint8Array): number {
      const client = open('cardinality');
      if (!round1Sent) {
        throw new PsiError('state', 'round 2 arrived before round 1 was sent');
      }
      const [setupBytes, responseBytes] = readRound2(round2);
      const size = call('cardinality', { bytes: round2.byteLength }, () =>
        client.getIntersectionSize(binding.readSetup(setupBytes), binding.readResponse(responseBytes)),
      );
      if (!Number.isInteger(size) || size < 0 || size > inputs.length) {
        // The cardinality is a count of this party's own items, so it cannot exceed its own set.
        // A value outside that range means the library was handed something it mis-parsed.
        throw new PsiError('cardinality', 'the library reported a cardinality outside this set', {
          context: { reported: size, inputSize: inputs.length },
        });
      }
      return size;
    },
    close(): void {
      if (closed) return;
      closed = true;
      handle.delete();
    },
  };
}

/**
 * The server half: the party that answers and learns nothing.
 *
 * The setup message is computed here, at session start, and not when round 1 arrives. It depends
 * only on this party's set and key — with `Raw` it is byte-identical whatever client size it is
 * asked for, which this package's tests pin — so computing it up front takes the most expensive
 * step of the protocol off the round trip (measured at 78 s of 291 s for 100k inputs, SUP-1239).
 */
export async function createPsiServer(options: PsiPartyOptions): Promise<PsiServerParty> {
  const inputs = checkInputs(options.inputs, 'server');
  const fpr = options.fpr ?? DEFAULT_FPR;
  const declaredClientSize = options.peerSetSize ?? inputs.length;
  assertSetSizesWithinLimit({ client: declaredClientSize, server: inputs.length }, fpr);

  const binding = await loadPsiBinding();
  const handle = create('server', () => binding.createServer(false));
  const facts = factsOf(binding);

  let setup: Uint8Array;
  try {
    setup = serialise('setup', () => handle.createSetupMessage(fpr, declaredClientSize, inputs, binding.raw));
  } catch (cause) {
    // The key exists by now and the caller gets no party to close it with, so it is released
    // here. A server whose setup failed holds a live native handle for the life of the process
    // otherwise, and that handle is the key.
    handle.delete();
    throw cause;
  }

  let answered = false;
  let closed = false;

  return {
    facts,
    inputSize: inputs.length,
    createRound2(round1: Uint8Array): Uint8Array {
      if (closed) throw new PsiError('state', 'this server was closed', { context: { step: 'round-2' } });
      if (answered) {
        throw new PsiError('state', 'this session was already answered; one request per session');
      }
      if (round1.byteLength === 0) {
        throw new PsiError('round-2', 'round 1 carried no bytes');
      }
      answered = true;
      const response = serialise('round-2', () => handle.processRequest(binding.readRequest(round1)));
      return packFrames([setup, response]);
    },
    close(): void {
      if (closed) return;
      closed = true;
      handle.delete();
    },
  };
}

function factsOf(binding: PsiBinding): PsiSessionFacts {
  return {
    protocol: PSI_PROTOCOL,
    library: PSI_LIBRARY,
    libraryVersion: binding.version,
    dataStructure: PSI_DATA_STRUCTURE,
    revealIntersection: false,
  };
}

function create<T>(side: 'client' | 'server', make: () => T): T {
  try {
    return make();
  } catch (cause) {
    throw new PsiError('load', `the library would not create a ${side}`, { cause });
  }
}

function serialise(step: 'setup' | 'round-1' | 'round-2', make: () => { serializeBinary(): Uint8Array }): Uint8Array {
  return call(step, {}, () => make().serializeBinary());
}

function readRound2(round2: Uint8Array): [Uint8Array, Uint8Array] {
  const [setupBytes, responseBytes] = unpackFrames(round2, 2);
  if (setupBytes === undefined || responseBytes === undefined) {
    throw new PsiError('frames', 'round 2 did not carry both the setup message and the response');
  }
  return [setupBytes, responseBytes];
}

/**
 * Every call into the library goes through here, so no `Assertion failed` ever reaches a caller
 * without the step that produced it.
 */
function call<T>(
  step: 'setup' | 'round-1' | 'round-2' | 'cardinality',
  context: Readonly<Record<string, string | number | boolean>>,
  run: () => T,
): T {
  try {
    return run();
  } catch (cause) {
    throw new PsiError(step, 'the library refused the call and does not say why', { cause, context });
  }
}
