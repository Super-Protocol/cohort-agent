import {
  hexDigest,
  type JsonValue,
  jcs,
  type PackTrust,
  sha256OfText,
  TrustStore,
} from '@cohort-agent/peer-attestation';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { GATE_CONFIG, type GateConfig } from '../config/gate-config.token.js';
import { NodeClient } from '../node/node-client.service.js';
import { SessionStore } from '../session/session.store.js';

/** How long one read of the applied trust is reused before the gate asks again. */
export const APPLIED_TRUST_CACHE_MS = 1_000;

/**
 * What this gate trusts, kept level with the trust its node applied
 * (ADR-010 §4.4).
 *
 * The gate verifies every caller against roots, peers and approved digests, and
 * those stopped being a file the moment an officer could approve a version
 * through the console. So before every hello and every `/a2a` request the gate
 * **pulls** `GET /internal/trust/applied` from its own node, over loopback — the
 * direction it already calls in — and replaces its store with the section it
 * reads.
 *
 * ## Why pulled, and why the gate gains no route
 *
 * The gate binds `0.0.0.0`: it is the Ingress target, so any route on it is
 * public. An endpoint here that took "replace your trust" or "close these
 * sessions" would therefore be a public primitive for dropping another
 * organization's sessions, which is why nothing is pushed to the gate and the
 * closures travel inside the document it asks for.
 *
 * ## Fail-closed, said precisely
 *
 * - **Before the first successful read** the mounted pack stands. That is
 *   generation 0 — the section the officer signed — and a handshake cannot be
 *   admitted without the node anyway, because the boundary decision is the
 *   node's.
 * - **A read that fails** leaves the last document standing, for at most one gate
 *   session lifetime from the last success. Past that the gate **refuses**: a
 *   verification against a list that may have been narrowed an hour ago is not a
 *   verification, and the honest answer is that this gate could not establish
 *   what it trusts. An `ERROR` and never a decision, which is ADR-001 item 5.
 * - **A generation that goes backwards is refused outright.** The chain is
 *   monotonic and append-only; an older — possibly wider — document is either a
 *   replay or a node that lost its claim, and in both cases the gate keeps what
 *   it has.
 */
@Injectable()
export class AppliedTrustReader {
  readonly #log = new Logger(AppliedTrustReader.name);
  #generation = 0;
  /** When the node last answered. `null` until it has. */
  #readAt: number | null = null;
  #checkedAt = 0;
  #inFlight: Promise<void> | null = null;
  /**
   * The closures already acted on, so one is acted on once.
   *
   * Bounded by the document it reads rather than by a clock: the node ages a
   * closure out after one gate-session lifetime, so a key the newest document no
   * longer names can never come back — the chain is append-only and
   * `sinceGeneration` only goes up. Pruning to what the document still lists
   * therefore keeps this exactly as large as the node's own list, instead of
   * growing by one key per closure for the life of the Pod.
   */
  #dropped = new Set<string>();

  constructor(
    @Inject(GATE_CONFIG) private readonly config: GateConfig,
    @Inject(TrustStore) private readonly trust: TrustStore,
    @Inject(NodeClient) private readonly node: NodeClient,
    @Inject(SessionStore) private readonly sessions: SessionStore,
  ) {}

  /** The applied trust generation in force in this gate. 0 is the mounted pack. */
  get generation(): number {
    return this.#generation;
  }

  /**
   * Bring the store level with the node, and answer whether this gate may serve.
   *
   * `null` when it may; a sentence when it may not, which the caller turns into
   * the refusal its own protocol speaks. One request at a time: a burst of
   * concurrent helloes shares one read rather than opening one loopback
   * connection each.
   */
  async refresh(now = Date.now()): Promise<string | null> {
    if (now - this.#checkedAt < APPLIED_TRUST_CACHE_MS) return this.#staleness(now);
    this.#inFlight ??= this.#read(now).finally(() => {
      this.#inFlight = null;
    });
    await this.#inFlight;
    return this.#staleness(now);
  }

  async #read(now: number): Promise<void> {
    let document: AppliedTrustDocument | null;
    try {
      document = (await this.node.appliedTrust()) as AppliedTrustDocument | null;
    } catch (cause) {
      // Not fatal on its own: the last document stands until it is too old to
      // stand on, and `#staleness` is what decides that.
      this.#log.warn(`the applied trust could not be read from the node: ${messageOf(cause)}`);
      this.#checkedAt = now;
      return;
    }
    this.#checkedAt = now;

    if (document === null) {
      /* This node applies nothing: its pack names no identity provider. The
         mounted pack is the trust in force and always will be, so the gate is
         never stale — recording the read is what keeps it from refusing a
         deployment that has no applied state to be behind. */
      this.#readAt = now;
      return;
    }

    if (document.organization !== this.trust.organization) {
      this.#log.error(
        `the node served an applied trust section for ${document.organization} and this gate is ${this.trust.organization}; keeping the trust in force`,
      );
      return;
    }
    if (document.generation < this.#generation) {
      this.#log.error(
        `the node served trust generation ${document.generation} where this gate holds ${this.#generation}; the chain is append-only, so the older document is refused`,
      );
      return;
    }

    const canonical = jcs(document.trust as unknown as JsonValue);
    const hash = await sha256OfText(canonical);
    if (hash !== document.trustHash) {
      /* The integrity check for this hop. The signature travels too and is what
         `verify` and the organization's auditor check the generation with
         **outside** the TEE; here the two containers are one Pod inside one
         enclave and the question is only whether the bytes that arrived are the
         document the node meant to serve. A hash that does not match is a
         truncated read or a document that disagrees with itself, and either way
         the trust in force stands. */
      this.#log.error(
        `the applied trust of generation ${document.generation} canonicalises to ${hash} and names ${document.trustHash}; keeping the trust in force`,
      );
      return;
    }

    if (document.generation !== this.#generation) {
      try {
        await this.trust.replace(document.trust);
      } catch (cause) {
        /* The last check of the section itself, and the one that can still refuse
           after the hash matched: a root whose recorded fingerprint is not the
           fingerprint of the certificate beside it, or one pinned on an untrusted
           network. A throw here must not leave `refresh` throwing — the caller is
           a request handler, and a 500 is neither the documented ERROR nor the
           403 the fail-closed path promises. The trust in force stands, the
           generation is not advanced, and `#readAt` is not moved: a gate that
           cannot take the section its node applied is a gate whose trust is going
           stale, which is exactly what the staleness window is for. */
        this.#log.error(
          `the applied trust of generation ${document.generation} was refused by this gate's store: ${messageOf(cause)}`,
        );
        return;
      }
      this.#log.log(
        `trust generation ${document.generation} is in force in the gate (${document.trustHash}, signed by ${document.signerKid})`,
      );
      this.#generation = document.generation;
    }
    this.#readAt = now;
    this.#close(document.closed ?? []);
  }

  /**
   * Drop the sessions an applied revoke closed.
   *
   * Idempotent by the exchange hash, because the document lists a closure for as
   * long as the node's process holds it and the gate reads that document once a
   * second. A closure with no exchange hash is about the peer as a whole — the
   * node had no agreement to name, and every session this gate holds for that
   * host goes.
   */
  #close(closed: readonly ClosedEntry[]): void {
    const seen = new Set<string>();
    for (const entry of closed) {
      const key = `${entry.hostname}|${entry.exchangeHash ?? '*'}|${entry.sinceGeneration}`;
      seen.add(key);
      if (this.#dropped.has(key)) continue;
      this.#dropped.add(key);
      /* Both sides spell the same 32 bytes differently and always have: a gate
         session carries the exchange hash as the hello announced it
         (`sha256/<base64url>`), and the node names an agreement by the hex an A2A
         message writes (architecture 5.1 keeps both framings on purpose). The one
         conversion is `hexDigest`, here, rather than two components comparing two
         spellings of one digest and reading the mismatch as nothing to close. */
      const closedHash = entry.exchangeHash === undefined ? undefined : hexDigest(entry.exchangeHash);
      const sessions = this.sessions
        .live()
        .filter(
          (session) =>
            session.callerHost === entry.hostname &&
            (closedHash === undefined || hexDigest(session.exchangeHash) === closedHash),
        );
      for (const session of sessions) this.sessions.forget(session.id);
      if (sessions.length > 0) {
        this.#log.log(
          `${sessions.length} session(s) of ${entry.hostname} were dropped: ${entry.reason} at generation ${entry.sinceGeneration}`,
        );
      }
    }
    // Only what this document still names. A closure the node has aged out is one
    // no gate session can be about any more, so remembering it buys nothing.
    this.#dropped = seen;
  }

  /** Whether the document in force is too old to verify against, and why. */
  #staleness(now: number): string | null {
    if (this.#readAt === null) return null;
    const age = now - this.#readAt;
    if (age <= this.config.sessionTtlMs) return null;
    return `this gate last read its node's applied trust ${Math.round(age / 1000)} s ago, which is longer than a session lives; it cannot establish what this organization trusts`;
  }
}

/** The fields this gate reads. The document carries more, for `verify` and the auditor. */
interface AppliedTrustDocument {
  organization: string;
  generation: number;
  trust: PackTrust;
  trustHash: string;
  signerKid: string;
  closed?: ClosedEntry[];
}

interface ClosedEntry {
  hostname: string;
  exchangeHash?: string;
  reason: string;
  sinceGeneration: number;
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
