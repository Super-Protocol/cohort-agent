import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { PolicySet } from '@cohort-agent/boundary';
import {
  hexDigest,
  type IdentityDocument,
  identityHashOf,
  type OrganizationPackTrustSection,
  type PinnedRoot,
  type VerifiedEndpoint,
  type VerifiedPeer,
} from '@cohort-agent/peer-attestation';
import {
  AppendOnlyViolation,
  type BundleManifest,
  exportBundle,
  jcs,
  MANIFEST_FILE,
  type ReceiptRecorder,
} from '@cohort-agent/receipts';
import type {
  ArchivedGuardrails,
  Provenance,
  PublishedTrustChain,
  SettingsDocument,
  SignedRecord,
  SignedSession,
  TrustProvenance,
} from '@cohort-agent/schemas';
import { provenanceSchema, trustProvenanceSchema } from '@cohort-agent/schemas';
import { Inject, Injectable, Logger } from '@nestjs/common';

import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import { RECEIPT_RECORDER } from './receipts.port.js';

/**
 * This node's part of the session bundle, beside its signed spans (ADR-006 decision 5).
 *
 * The spans and their signatures come out of the receipt store; everything else a reader needs to
 * re-check them has to be put there by the code that held it at the time — the evidence bundle as
 * it was fetched over the pinned channel, the TLS leaf that channel was pinned to, the identity
 * document the peer served, the officer-signed trust section, the policy set, the canonical
 * AuthZEN request, the entity set it was evaluated with, the handshake proofs and the passports.
 *
 * Two rules, both from the store's own append-only discipline:
 *
 * - **Nothing is written twice with different bytes.** Re-putting identical bytes is a no-op, so
 *   a retried step is idempotent. Where one path could legitimately carry two different documents
 *   — a peer that proved itself twice — the name carries a digest of the document rather than
 *   letting the second overwrite the first.
 * - **A failure to archive is logged, never thrown.** The bundle is evidence about a session; a
 *   session must not fail because its evidence could not be filed. What the bundle then lacks
 *   `verify` prints as "not proven", which is exactly the right outcome and is visible.
 */
@Injectable()
export class SessionBundleService {
  readonly #logger = new Logger(SessionBundleService.name);
  #snapshot: Promise<BundleSnapshot> | null = null;
  #snapshotAt = 0;

  constructor(
    @Inject(NODE_CONFIG) private readonly config: NodeConfig,
    @Inject(RECEIPT_RECORDER) private readonly recorder: ReceiptRecorder,
  ) {}

  get bundleDir(): string {
    return this.recorder.store.bundleDir;
  }

  /** The organization pack's trust section, exactly as the officer signed it. */
  async recordTrust(): Promise<void> {
    await this.#attempt('the organization pack', async () => {
      const raw = this.config.packDocument as OrganizationPackTrustSection;
      // Only the signed trust section and the key that signed it: the boundary half of a pack
      // carries a study brief and a dataset pointer, which are this organization's business.
      const section: OrganizationPackTrustSection = {
        version: '1',
        organization: raw.organization,
        officer: raw.officer,
        trust: raw.trust,
        trustSignature: raw.trustSignature,
      };
      await this.#putJson(join('trust', `${this.config.organization}.approved-digests.json`), section);
      for (const root of raw.trust.roots ?? []) {
        await this.#putRoot(root);
      }
    });
  }

  /**
   * One pinned root, named by its cloud **and** its fingerprint.
   *
   * Not by the cloud alone: a pack may pin several roots for one cloud — it has to, during a root
   * rotation — and two parts of one merged bundle that both wrote `trust/<cloud>.root.pem` with
   * different certificates would be a merge with no answer. `verify` reads the name as opaque and
   * takes the cloud from the officer-signed entry that pins the fingerprint.
   */
  async #putRoot(root: PinnedRoot): Promise<void> {
    const name = `${root.cloud}-${hexDigest(root.fingerprint).slice(0, 12)}`;
    await this.#put(join('trust', `${name}.root.pem`), root.pem);
    await this.#putJson(join('trust', `${name}.root-quote.json`), {
      cloud: root.cloud,
      name: root.name,
      fingerprint: root.fingerprint,
      pinnedBy: root.pinnedBy,
      pinnedAt: root.pinnedAt,
      quoteVerdict: root.quoteVerdict,
    });
  }

  /**
   * The applied trust generation in force, for the digest decisions this session
   * recorded (ADR-010 §4.4).
   *
   * Beside the officer-signed section and never instead of it: generation 0 is
   * the officer's own document and is what anchors the chain this one carries, so
   * `verify` reads both and holds the applied section to an unbroken chain back to
   * the officer's — the same rule step 5a applies to an applied policy set.
   *
   * One file per generation, because the bundle is append-only and a session that
   * saw an apply names two trust generations: a file overwritten in place would
   * leave half the session's digest decisions uncheckable, and one that kept only
   * the first would leave the other half.
   *
   * Nothing is written on a deployment that applies nothing — such a node has no
   * generation of its own and the officer's section is the whole of its trust.
   */
  async recordAppliedTrust(document: { generation: number; organization: string }): Promise<void> {
    await this.#attempt('the applied trust', async () => {
      await this.#putJson(
        join('trust', `${this.config.organization}.applied-trust-g${document.generation}.json`),
        document,
      );
    });
  }

  /**
   * The chain of applied trust records, so the bundle says which generation was
   * in force (ADR-010 §3.3, §4.4a item 1).
   *
   * `trust/<org>.provenance.json`, beside `policies/<org>/provenance.json` and
   * for the same reason: the ledger publishes the chain on its own path, and a
   * session bundle is a document a reader may be handed on its own. The two are
   * separate files because the two chains are checked against different documents
   * — a boundary record links by `policyHash`, a trust record by the hash of a
   * trust section's canonical form.
   *
   * It is what makes the absence of an applied section **visible**. Without it, a
   * bundle from which `trust/<org>.applied-trust-g1.json` is missing is
   * indistinguishable from a bundle of a deployment that applied nothing, and
   * `verify` would check the session's digest decisions against the officer pack
   * while the node took them under generation 1 (SUP-1452).
   *
   * Written with `writeDerived`, the same exception the boundary chain takes: the
   * file is derived from the sealed state, which stays the authority, so
   * re-writing it after a generation was appended cannot lose a record. An empty
   * chain writes nothing — a node that applies nothing has no chain to claim, and
   * an empty document would be a claim.
   *
   * It carries the **whole** history since SUP-1458 — the section of every
   * generation of the chain in force, and every chain a re-signed pack superseded
   * — and that is what makes a store which outlives a re-anchoring readable. Such
   * a store is append-only and re-opened at every start: its
   * `approved-digests.json` is the officer section of the lifetime it was opened
   * in and cannot be replaced, while this file is replaceable. One file that is
   * complete is therefore the only place the two lifetimes can be lined up, and a
   * chain that began at the second pack's generation 0 left the store's own
   * archived section unloadable — a verdict that reads like a forgery over a node
   * that did nothing wrong.
   */
  async recordTrustChain(chain: PublishedTrustChain = EMPTY_TRUST_CHAIN): Promise<void> {
    if (chain.records.length === 0) return;
    await this.#attempt('the applied trust chain', async () => {
      const provenance = trustProvenanceSchema.parse({
        version: '1',
        organization: this.config.organization,
        records: [...chain.records],
        officer: chain.officer,
        sections: [...chain.sections],
        superseded: [...chain.superseded],
      } satisfies TrustProvenance);
      await this.recorder.store.writeDerived(
        join('trust', `${this.config.organization}.provenance.json`),
        `${jcs(provenance as never)}\n`,
      );
    });
  }

  /**
   * This node's own `identity.json`, as the gate publishes it.
   *
   * Written **replaceably**, which is the second exception to the append-only
   * discipline beside `provenance.json` and for the same reason: the document is
   * derived from this process's own key state, and that state moves in exactly
   * one documented way — a signing-key rotation, which retires a key into
   * `keys.retiredSigning[]` and adds a new one (ADR-010 §5.5). A later copy
   * therefore strictly contains an earlier one, so re-writing it cannot lose a
   * key a span was signed with. Leaving it append-only was the bug this replaced:
   * a session that saw a rotation kept the pre-rotation document and every span
   * signed afterwards was uncheckable against it.
   */
  async recordIdentity(document: IdentityDocument): Promise<void> {
    await this.#attempt('the identity document', async () => {
      await this.recorder.store.writeDerived(
        join('identity', `${this.config.organization}.json`),
        `${jcs(document as never)}\n`,
      );
    });
  }

  /**
   * The policy set this node loaded, file by file, with the officer's signature.
   *
   * Copied rather than referenced: `verify` re-loads it through the same loader the node refuses
   * to start without, which reads the manifest, the schema, every `.cedar` file and
   * `entities.json` from one directory (architecture 4.5).
   *
   * Every entry is resolved with `stat`, which follows a symbolic link, because in a deployment
   * the set is a Kubernetes Secret volume and a Secret volume is a directory of symlinks into
   * `..data/<timestamp>/`. A `Dirent` reports the entry's own type, so `isFile()` was false for
   * every file of a mounted set and the archive came out silently empty (SUP-1298). The
   * `..`-prefixed entries Kubernetes lays the volume out with are the mechanism, not the set, and
   * the files they hold are already reached through the links beside them.
   *
   * The set is flat by contract, so this lists one directory and does not walk.
   *
   * Since ADR-010 §2.2 the set may not be a directory at all: a generation the
   * console applied lives sealed on the state volume and in this process's
   * memory, so the bytes are read through the set's own `files` rather than off a
   * path. The directory discipline above now lives in `directoryPolicySet`, which
   * is what a mounted set is read through.
   */
  async recordPolicySet(set: PolicySet, generation = 0): Promise<void> {
    await this.#attempt('the policy set', async () => {
      // Generation 0 is `policies/<org>/`, which is where `verify` has always
      // looked and where a bundle from a node that applies nothing still is.
      // Every generation after it is a directory of its own beside it, because the
      // bundle is append-only and a session that saw an apply names **two**
      // meaning hashes in its receipts: a bundle that overwrote the set in place
      // would leave half its Cedar decisions unreplayable, and one that kept only
      // the first would leave the other half.
      const target =
        generation === 0 ? join('policies', set.organization) : join('policies', set.organization, `g${generation}`);
      let copied = 0;
      for (const name of set.files.list()) {
        const bytes = set.files.read(name);
        if (bytes === undefined) continue;
        await this.#put(join(target, name), bytes);
        copied += 1;
      }
      // A policy set is never empty: the manifest alone is one file, and the node would not have
      // started without the schema and a `.cedar` beside it. Nothing copied therefore means this
      // did not read the set, and that has to be the failure `#attempt` logs — a bundle with a
      // silent hole in it leaves `verify` naming one missing part per decision and no cause for
      // any of them, which is how this survived every measurement from 0.1.2 to 0.1.5.
      if (copied === 0) throw new Error(`no file to copy from ${set.directory}`);
    });
  }

  /**
   * The rails every model call of this session ran under (ADR-010 §8.3).
   *
   * The version, the hash and the per-file digests — never the files themselves. A rails
   * configuration is the officer's and travels in the pack; what a published bundle owes a
   * sceptic is the ability to say which rails a conclusion was reached under, and that is this
   * document and the `agent.model.call` spans naming the same hash. `verify` says so where they
   * agree and fails where they do not.
   */
  async recordGuardrails(guardrails: ArchivedGuardrails): Promise<void> {
    await this.#attempt('the rails configuration', () =>
      this.#putJson(join('settings', `${this.config.organization}.guardrails.json`), guardrails),
    );
  }

  /**
   * The chain of applied records, so a bundle stays self-contained
   * (ADR-010 §3.8).
   *
   * The ledger is published on its own path and a session bundle is a document a
   * reader may be handed on its own, so the slice the bundle's policy set depends
   * on is copied in beside it. `verify` step 5a reads exactly this file: a set
   * signed by a signing key with no chain behind it is not a set this node ever
   * ran.
   *
   * Written with `writeDerived` rather than `putArtifact`, which is the one
   * exception the append-only store makes: this file is derived from the sealed
   * state, which stays the authority, so re-writing it after a generation was
   * appended cannot lose a record. An empty chain writes nothing — a node with no
   * applied state has no provenance to claim, and an empty document would be a
   * claim.
   */
  async recordProvenance(records: readonly SignedRecord[] = []): Promise<void> {
    if (records.length === 0) return;
    await this.#attempt('the applied provenance', async () => {
      const provenance = provenanceSchema.parse({
        version: '1',
        organization: this.config.organization,
        records: [...records],
      } satisfies Provenance);
      await this.recorder.store.writeDerived(
        join('policies', this.config.organization, 'provenance.json'),
        `${jcs(provenance as never)}\n`,
      );
    });
  }

  /**
   * The settings this session ran under (ADR-010 §5.2).
   *
   * `settings/<org>.json`, beside the rails configuration and the policy set. It
   * is here because `docs/local-agent.md` makes a determinism claim — "the same
   * criteria lead to the same decision across runs" — and that claim is about the
   * four sampling numbers and the model name as much as about the prompts. A
   * bundle that carried the Cedar and not these would be a bundle the claim
   * cannot be checked against.
   *
   * The document is the signed one's payload and carries no credential: the
   * Router key is in the pack's unsigned `credentials` sibling and has never been
   * in a settings document (SUP-1296).
   *
   * Written **replaceably**, unlike everything else here: a session that saw a
   * settings change ran the first half of its model calls under one document and
   * the second under another, and a reader is owed the one in force at the end
   * beside the chain that says when it moved. The chain is `provenance.json`,
   * which every generation is in.
   */
  async recordSettings(settings: SettingsDocument): Promise<void> {
    await this.#attempt('the settings in force', async () => {
      await this.recorder.store.writeDerived(
        join('settings', `${this.config.organization}.json`),
        `${jcs(settings as never)}\n`,
      );
    });
  }

  /**
   * The session this bundle is of, as the node signed it (ADR-010 §5.1).
   *
   * `sessions/<id>.json`: the parameters an operator started the session with, the
   * boundary and the generation in force when it started, the opaque hash of who
   * authorized it, and the organization signing key's signature over the whole of
   * it. A reader who fetched this bundle checks it against the signing key
   * `identity.json` publishes — the same routine as the settings document and the
   * applied policy set beside it.
   *
   * Written with `putArtifact` and not `writeDerived`: a session's parameters are
   * fixed when it starts and a second run is a second session, so there is nothing
   * here a later write could legitimately replace.
   *
   * Only the node that *started* the session writes one. A responder files its
   * half of the exchange under the caller's id and signs no document for it: what
   * the session was started with is the caller's statement, and a second document
   * from a second signer would be two answers to one question.
   */
  async recordSession(signed: SignedSession): Promise<void> {
    await this.#attempt(`the session document of ${signed.session.sessionId}`, async () => {
      await this.#putJson(join('sessions', `${signed.session.sessionId}.json`), signed);
    });
  }

  /** A peer this node attested outbound: its evidence, the leaf it was pinned to, its document. */
  async recordPeer(peer: VerifiedPeer): Promise<void> {
    const name = this.#nameOf(peer.hostname);
    await this.#attempt(`the evidence of ${peer.hostname}`, async () => {
      await this.#put(join('evidence', `${name}.bundle.json`), peer.evidenceBundleJson);
      await this.#put(join('evidence', `${name}.tls-leaf.pem`), peer.tlsLeafPem);
      await this.#putObservedIdentity(name, peer.identity, peer.identityHash);
    });
  }

  /**
   * A peer this node served, as the gate attested it: its identity document, its Deployment
   * Evidence and the leaf the channel was pinned to (SUP-1453).
   *
   * The gate holds the pinned channel for an inbound caller, so what is archived here is what the
   * gate forwarded — and it forwards the evidence bundle and the leaf whole, not only the digest
   * and the fingerprint it summarised them into. They are archived **where the verdict was
   * reached**, which for a caller is here, because a session's bundle exists to let a sceptic
   * re-check every participant's deployment offline and a verdict is no less reached for having
   * been reached inbound.
   *
   * Archiving them only outbound is the defect SUP-1453 is: a peer that asked a question this node
   * never answered — a responder that could not gather from a laboratory, a laboratory that was
   * down, an operator who stopped the session early — left no Deployment Evidence of that peer in
   * the session at all, and `verify --from` read the session `INCOMPLETE` for a reason that had
   * nothing to do with what went wrong. The sponsor whose question went unanswered is exactly the
   * participant a reader would want to check.
   *
   * **Not** under the names {@link recordPeer} writes, which is the one thing this could not do:
   * `evidence/<organization>.bundle.json` is where the node that initiated to a peer archives what
   * it pinned, and the platform re-signs a deployment's evidence every 60 s (architecture 5.3,
   * SUP-1281). A session in which this node serves an organization and another node calls it — the
   * storyboard's own arc, Pharma to the Clinic to a laboratory — has two parts holding different
   * bytes of one claim, and under one name `verify --from` refuses the merge and fails a session in
   * which nothing went wrong. So an observation is named by a digest of the bytes observed, the way
   * {@link #putObservedIdentity} names a document, and for the same reason: identical copies merge,
   * different ones sit beside each other and say so. `Bundle.evidenceKeysOf` is what reads them.
   *
   * Two attempts and not one, so a store that refuses the evidence still files the document: they
   * are separate claims, and before SUP-1453 the document was filed here unconditionally.
   */
  async recordCaller(caller: AttestedCaller): Promise<void> {
    const name = this.#nameOf(caller.hostname);
    await this.#attempt(`the identity document of ${caller.hostname}`, async () =>
      this.#putObservedIdentity(name, caller.identity, await identityHashOf(caller.identity as IdentityDocument)),
    );
    await this.#attempt(`the evidence of the caller ${caller.hostname}`, async () => {
      const stem = `${name}-${createHash('sha256').update(caller.evidenceBundleJson, 'utf8').digest('hex').slice(0, 12)}`;
      await this.#put(join('evidence', 'observed', `${stem}.bundle.json`), caller.evidenceBundleJson);
      await this.#put(join('evidence', 'observed', `${stem}.tls-leaf.pem`), caller.tlsLeafPem);
    });
  }

  /**
   * What **this** node saw another node serving, named by the document it saw
   * (SUP-1424).
   *
   * Not `identity/<peer>.json`, which is where a node publishes its **own**
   * document and is written by that node alone. The two are different claims and a
   * merge of them has no answer: an observation is "at this moment, over a channel
   * pinned to this leaf, that hostname served this document", and it is archived
   * append-only because a later observation does not contain an earlier one — the
   * peer may have been redeployed in between, as the recording stand's Clinic was
   * while its sponsor's session was open. Written to the one name both parts of a
   * merged bundle could claim, it made `verify --from <the five hostnames>` refuse
   * the bundle at assembly: `identity/clinic.json` published twice with different
   * bytes, by the sponsor that handshook the previous deployment and by the
   * deployment now serving.
   *
   * So an observation carries the digest of what was observed, the way a pinned
   * root carries the digest of the certificate (`#putRoot`) and for the same
   * reason: two observations of one hostname, and an observation beside the
   * hostname's own document, are then three files and never one contested one. A
   * session that saw a peer replaced carries both observations and says so, which
   * is a fact about that session rather than a defect of the bundle.
   */
  async #putObservedIdentity(name: string, identity: unknown, identityHash: string): Promise<void> {
    await this.#putJson(join('identity', 'observed', `${name}-${hexDigest(identityHash).slice(0, 12)}.json`), identity);
  }

  /** The model endpoint, keyed by its hostname: it is not a peer organization (ADR-001 item 6). */
  async recordModelEndpoint(endpoint: VerifiedEndpoint): Promise<void> {
    await this.#attempt(`the evidence of ${endpoint.hostname}`, async () => {
      await this.#put(join('evidence', `${endpoint.hostname}.bundle.json`), endpoint.evidenceBundleJson);
      await this.#put(join('evidence', `${endpoint.hostname}.tls-leaf.pem`), endpoint.tlsLeafPem);
    });
  }

  /**
   * The canonical AuthZEN request and the entity set it was evaluated with.
   *
   * Keyed by the **hex** spelling of the exchange hash, because the canonical `sha256/<base64url>`
   * framing carries a `/` and a file name cannot. The same spelling the presented-chain cache uses.
   */
  async recordExchange(args: {
    exchangeHash: string;
    request: unknown;
    /** The Cedar entity set, as the engine holds it. Typed loosely so this module needs no engine. */
    entities: readonly unknown[];
    counterProposal?: unknown;
  }): Promise<void> {
    const hex = hexDigest(args.exchangeHash);
    if (hex === '') return;
    await this.#attempt(`the exchange request ${hex}`, async () => {
      await this.#putJson(join('requests', `${hex}.json`), {
        exchangeHash: args.exchangeHash,
        request: args.request,
        ...(args.counterProposal === undefined ? {} : { counterProposal: args.counterProposal }),
      });
      await this.#putJson(join('entities', this.config.organization, `${hex}.json`), args.entities);
    });
  }

  /**
   * A `HandshakeProve`, named after the peer it concerns and a digest of the proof itself.
   *
   * The digest is in the name because one peer may prove itself more than once in a session — a
   * counter-proposal is a second round with a second nonce — and a bundle that kept only the first
   * would be a bundle whose receipts name a proof it does not carry.
   */
  async recordProof(hostname: string, jws: string): Promise<void> {
    const name = this.#nameOf(hostname);
    await this.#attempt(`the handshake proof of ${hostname}`, async () => {
      const digest = createHash('sha256').update(jws, 'utf8').digest('hex').slice(0, 12);
      await this.#put(join('handshake', `${name}-${digest}.prove.jws`), `${jws}\n`);
    });
  }

  /** Every passport of a chain, by its `jti`. */
  async recordPassports(chain: readonly string[]): Promise<void> {
    for (const token of chain) {
      const jti = jtiOf(token);
      if (jti === undefined) continue;
      await this.#attempt(`passport ${jti}`, () => this.#put(join('tokens', `${jti}.jwt`), `${token}\n`));
    }
  }

  /**
   * The bundle as one consistent set of bytes: the manifest and every file it covers.
   *
   * A **snapshot**, not a path, and that is the point. The spans file and its signatures are
   * re-derived from the append-only journal on every export, so a session that is still running
   * moves them; a reader that fetched the manifest and then read a file off disk a moment later
   * would be handed a newer span file under an older hash, and would report a bundle that does not
   * match its own manifest. Serving both from one capture makes that impossible inside the window.
   *
   * Throttled because the hash tree is recomputed each time, and a dashboard polling the gate must
   * not turn into a hashing loop.
   */
  async export(): Promise<BundleSnapshot> {
    const cached = this.#snapshot;
    if (cached !== null && Date.now() - this.#snapshotAt < EXPORT_THROTTLE_MS) {
      return cached;
    }
    const taken = (async () => {
      await this.recorder.flush();
      const result = await exportBundle(this.recorder.store, { participants: [this.config.organization] });
      // The manifest's own bytes come off disk too, so what a reader hashes is what `exportBundle`
      // wrote rather than this process's idea of how to serialise it.
      const files = new Map<string, Buffer>();
      for (const key of [MANIFEST_FILE, ...Object.keys(result.manifest.files)]) {
        files.set(key, await readFile(join(result.bundleDir, ...key.split('/'))));
      }
      return { manifest: result.manifest, files } satisfies BundleSnapshot;
    })();
    this.#snapshot = taken;
    try {
      const snapshot = await taken;
      this.#snapshotAt = Date.now();
      return snapshot;
    } catch (cause) {
      // A failed export is not cached: the next request tries again rather than being handed the
      // same rejection for the rest of the window.
      if (this.#snapshot === taken) this.#snapshot = null;
      throw cause;
    }
  }

  /** The bundle names a peer by the organization the signed pack gives it, never by a guess. */
  #nameOf(hostname: string): string {
    return this.config.trust.peers.find((peer) => peer.hostname === hostname)?.organization ?? hostname;
  }

  /**
   * A JSON file of the bundle, in its RFC 8785 canonical form.
   *
   * Canonical rather than pretty-printed because several parts of one merged bundle may carry the
   * same document: a request is archived by both sides of a handshake, and an observation of one
   * identity document by every peer that fetched it — under the same name, because the name is the
   * digest of what they saw. Two writers that agreed on the document and not on its key order would
   * be a merge conflict over nothing. It is also the form a signature covers, so canonicalising
   * loses nothing.
   */
  async #putJson(relativePath: string, value: unknown): Promise<void> {
    await this.#put(relativePath, `${jcs(value)}\n`);
  }

  async #put(relativePath: string, contents: string | Uint8Array): Promise<void> {
    try {
      await this.recorder.store.putArtifact(relativePath, contents);
    } catch (cause) {
      if (cause instanceof AppendOnlyViolation) {
        // Two different documents for one path. The first stands: a bundle is append-only, and
        // overwriting evidence to make a later write succeed is the one thing it must not do.
        this.#logger.warn(`${relativePath} is already in the bundle with other bytes; keeping the first`);
        return;
      }
      throw cause;
    }
  }

  async #attempt(what: string, work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (cause) {
      this.#logger.warn(`${what} could not be archived in the session bundle: ${messageOf(cause)}`);
    }
  }
}

/**
 * What an inbound caller's verdict leaves to archive, as the gate forwarded it.
 *
 * A structural subset of the gate's admitted-caller envelope rather than the envelope itself: this
 * module files documents and has no business knowing what else travels beside them.
 */
export interface AttestedCaller {
  hostname: string;
  /** The identity document the gate fetched; hashed here to name the observation. */
  identity: unknown;
  /** The exact bytes served at `/.well-known/swarm-evidence`, as the gate read them. */
  evidenceBundleJson: string;
  /** PEM of the leaf the channel those bytes came over was pinned to. */
  tlsLeafPem: string;
}

/** The bundle as one capture: the manifest and the bytes its hashes were taken over. */
export interface BundleSnapshot {
  manifest: BundleManifest;
  files: ReadonlyMap<string, Buffer>;
}

/** How long one capture of the bundle is served before another is taken. */
const EXPORT_THROTTLE_MS = 2_000;

/** A deployment that applies nothing: no chain, nothing to write. */
const EMPTY_TRUST_CHAIN: PublishedTrustChain = {
  records: [],
  sections: [],
  officer: { kid: '', jwk: {} },
  superseded: [],
};

/** The `jti` of a passport, read from its payload without verifying it: this only names a file. */
function jtiOf(token: string): string | undefined {
  const payload = token.split('.')[1];
  if (payload === undefined) return undefined;
  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { jti?: unknown };
    return typeof claims.jti === 'string' && /^[A-Za-z0-9._-]{1,120}$/.test(claims.jti) ? claims.jti : undefined;
  } catch {
    return undefined;
  }
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
