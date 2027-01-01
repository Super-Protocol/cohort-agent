import {
  hexDigest,
  type IdentityDocument,
  identityHashOf,
  verifyIdentityDocument,
} from '@cohort-agent/peer-attestation';
import { type DisplayNames, digestHandle, fit, handle, nothingRechecked } from '../brief.js';
import { type Bundle, messageOf } from '../bundle.js';
import type { StepRecorder } from '../report.js';
import { type Receipt, text } from '../spans.js';
import type { EvidenceOutcome } from './evidence.js';

export interface IdentityCheckParams {
  bundle: Bundle;
  step: StepRecorder;
  /** One name per party on screen (SUP-1287). */
  names: DisplayNames;
  /** Node name to the hostname its part names. */
  hosts: ReadonlyMap<string, string>;
  /** Every receipt in the bundle, from every node. */
  receipts: readonly Receipt[];
  evidence: EvidenceOutcome;
}

export interface IdentityOutcome {
  /** The verified identity document of each node, for the passport and span-signature steps. */
  documents: Map<string, IdentityDocument>;
}

/**
 * Step 3 — `identity.json` verifies with its own receipt key, and a peer saw it served there.
 *
 * The document's trust does not come from its signature: it comes from having been served on the
 * hostname whose TLS leaf is in the node's evidence, observed by a peer over a pinned channel
 * (architecture 1.2). The signature is what ties the document to the receipt key, so that a span
 * and the document naming its key stand or fall together.
 *
 * So this step makes the cycle explicit, which is the sentence the last scene rests on: node A's
 * spans are signed by a key that A's `identity.json` lists, that document hashes to what **B**
 * recorded in its own signed `handshake.peer.identity` span, and B's spans are signed by a key
 * that B's `identity.json` lists — which A vouched for in the same way. In a two-party session
 * each party vouches for the other's key binding and neither vouches for its own.
 */
export async function checkIdentity(params: IdentityCheckParams): Promise<IdentityOutcome> {
  const { bundle, step } = params;
  const documents = new Map<string, IdentityDocument>();

  for (const [node, hostname] of params.hosts) {
    const name = params.names.ofNode(node);
    // This bundle's copy of the document: the node's own where its part is here,
    // and otherwise the last observation of it another part archived (SUP-1424).
    const key = bundle.identityKeyOf(node);

    // What nothing of this node could be re-checked against, said before anything is read of its
    // identity document.
    //
    // Step 2 folds its own "no evidence bundle, and none was required" line into this sentence, so
    // the sentence has to be written whatever becomes of `identity.json` below: a node whose
    // document is missing or does not verify used to fall out of `checkObservation` and take step
    // 2's folded claim off the frame with it (SUP-1289).
    const observers = observersOf(params, node, hostname);
    const archived = params.evidence.verified.has(node);
    if (!archived) {
      step.notProven(
        `${node}: no archived Deployment Evidence of it travels in this bundle, so the digest and the leaf its receipts name were not re-checked against a deployment`,
        undefined,
        nothingRecheckedLine(params, node, { archived, observed: observers.length > 0 }),
        nothingRechecked(node),
      );
    }
    if (observers.length === 0) {
      step.notProven(
        `${node}: no other node's receipts record having fetched ${hostname}'s identity document, so its key binding is not attested by observation here`,
        undefined,
        // Where the line above was printed it already says both absences; here it is the whole
        // sentence, and the fold it names is the one that carries it either way.
        archived ? nothingRecheckedLine(params, node, { archived, observed: false }) : false,
        nothingRechecked(node),
      );
    }

    const raw = bundle.json<unknown>(key);
    if (raw === undefined) {
      step.missing(
        `${node}: ${key} is not in the bundle`,
        undefined,
        `${name}: its identity document is not in the bundle`,
      );
      continue;
    }
    if (raw === null) {
      step.fail(`${node}: ${key} is not JSON`, undefined, `${name}: its identity document is not JSON`);
      continue;
    }

    const checked = await verifyIdentityDocument({ raw });
    if (!checked.ok) {
      step.fail(
        `${node}: ${key} does not verify (${checked.reason}): ${checked.detail}`,
        undefined,
        fit(`${name}: its identity document does not verify — ${checked.reason}`),
      );
      continue;
    }
    const document = checked.document;

    if (document.hostname !== hostname) {
      step.fail(
        `${node}: ${key} names host ${document.hostname} where its receipts name ${hostname}`,
        undefined,
        fit(`${name}: its identity document names ${document.hostname}, its receipts name ${hostname}`),
      );
      continue;
    }
    const attested = params.evidence.verified.get(node);
    if (attested !== undefined && hexDigest(document.evidenceDigest) !== attested.evidenceDigest) {
      step.fail(
        `${node}: ${key} names digest ${document.evidenceDigest} where the evidence attests to ${attested.evidenceDigest}`,
        undefined,
        fit(
          `${name}: its document names digest ${digestHandle(document.evidenceDigest)}, the evidence attests ${digestHandle(attested.evidenceDigest)}`,
        ),
      );
      continue;
    }

    documents.set(node, document);
    step.pass(`${node}: identity.json signed by receipt key ${document.keys.receipt.kid}, naming ${document.hostname}`);

    await checkObservation({ ...params, node, hostname, observers, document, identityHash: checked.identityHash });
    checkSigningKey({ ...params, node, hostname, observers, document });
  }

  if (params.hosts.size === 0) {
    step.missing('the bundle names no node whose identity document could be checked');
  }

  return { documents };
}

/**
 * Step 3a — the organization signing key, attested by observation (ADR-010 §2.5).
 *
 * A node that applied a boundary change signed the new set with a key it
 * generated inside itself, and a key a node vouches for on its own behalf proves
 * nothing: the node does not attest itself (ADR-009). What makes the signature
 * worth something is the same cycle the receipt key rests on — the key was
 * published in `identity.json`, served on the hostname whose TLS leaf is in this
 * deployment's evidence, and **another** node recorded the kid it saw there in
 * its own signed `handshake.peer.identity` span.
 *
 * Three outcomes, and the difference between them is what a reader is owed:
 *
 * - No signing key at all is **silence**, not a finding. A node whose pack names
 *   no identity provider applies nothing and publishes none; step 5a is what
 *   catches a set signed by a key the document does not list.
 * - A key published and observed is a pass that names the observer.
 * - A key published and **not** observed is "not proven": the deployment may well
 *   hold it, and nothing in this bundle says a peer ever saw it served there.
 */
function checkSigningKey(
  args: IdentityCheckParams & {
    node: string;
    hostname: string;
    observers: readonly Receipt[];
    document: IdentityDocument;
  },
): void {
  const { step, node, document } = args;
  const signing = document.keys.signing;
  if (signing === undefined) return;

  const name = args.names.ofNode(node);
  const retired = (document.keys.retiredSigning ?? []).map((key) => key.kid);
  const observed = args.observers.filter(
    (observer) => text(observer.attributes['peer.signing_key_kid']) === signing.kid,
  );

  if (observed.length === 0) {
    const sawSomethingElse = args.observers
      .map((observer) => text(observer.attributes['peer.signing_key_kid']))
      .filter((kid): kid is string => kid !== undefined);
    if (sawSomethingElse.length > 0) {
      step.fail(
        `${node}: ${sawSomethingElse.join(', ')} was observed as its signing key on ${args.hostname} and identity.json lists ${signing.kid}`,
        undefined,
        fit(`${name}: the signing key a peer observed is not the one its document lists`),
      );
      return;
    }
    step.notProven(
      `${node}: identity.json lists signing key ${signing.kid} and no other node's receipts record having observed it on ${args.hostname}, so the key a policy set was signed with is not attested by observation here`,
      undefined,
      fit(`${name}: its signing key is not attested by observation`),
    );
    return;
  }

  for (const observer of observed) {
    step.pass(
      `${node}: signing key ${signing.kid} attested by observation of ${observer.node} on ${args.hostname}${retired.length > 0 ? `, with ${retired.length} retired key(s) still resolvable by kid` : ''}`,
    );
  }
}

/**
 * What a node nobody admitted leaves behind, in one line.
 *
 * A peer refused at the digest step — the storyboard's Lab C — was refused before there was
 * anything to archive: no deployment collected its evidence and no peer recorded fetching its
 * identity document. Both are absences by the rule rather than defects of the bundle, and a reader
 * of the frame is owed the conclusion rather than the two files it was derived from.
 */
function nothingRecheckedLine(
  args: IdentityCheckParams,
  node: string,
  found: { archived: boolean; observed: boolean },
): string {
  const gaps = [
    ...(found.archived ? [] : ['no archived evidence']),
    ...(found.observed ? [] : ['no observed key binding']),
  ];
  // Only a node no admitted session names was refused that early. Where the bundle *had* to carry
  // the evidence, step 2's `×` line is the sentence, and this one must not call it a refusal.
  const refused = !found.archived && !found.observed && !args.evidence.required.has(node);
  return `${args.names.ofNode(node)}: ${gaps.join(', ')}${refused ? ' — refused, nothing to re-check' : ''}`;
}

/** The *other* nodes whose signed receipts record having fetched this one's identity document. */
function observersOf(args: IdentityCheckParams, node: string, hostname: string): readonly Receipt[] {
  return args.receipts.filter(
    (receipt) =>
      receipt.node !== node &&
      receipt.name === 'handshake.peer.identity' &&
      text(receipt.attributes['peer.hostname']) === hostname,
  );
}

/**
 * The other half of the cycle: some *other* node's signed span recording this document.
 *
 * `handshake.peer.identity` carries the hash of the document the observer fetched; the
 * `handshake.peer.tls` span of the same peer carries the leaf it was pinned to while fetching it.
 * Both are that observer's own receipts, signed with that observer's receipt key in step 4, so
 * the claim this step prints is attributed to a party and never to the bundle.
 */
async function checkObservation(
  args: IdentityCheckParams & {
    node: string;
    hostname: string;
    observers: readonly Receipt[];
    document: IdentityDocument;
    identityHash: string;
  },
): Promise<void> {
  const { step, node, hostname, document, identityHash, observers } = args;
  const name = args.names.ofNode(node);

  let recomputed: string;
  try {
    recomputed = await identityHashOf(document);
  } catch (cause) {
    step.fail(
      `${node}: the identity document does not canonicalise: ${messageOf(cause)}`,
      undefined,
      fit(`${name}: its identity document does not canonicalise`),
    );
    return;
  }
  if (recomputed !== identityHash) {
    step.fail(
      `${node}: the identity hash is not stable over its own document`,
      undefined,
      `${name}: its identity hash is not stable over its own document`,
    );
    return;
  }

  for (const observer of observers) {
    const observedHash = text(observer.attributes['peer.identity_hash']);
    if (observedHash !== identityHash) {
      step.fail(
        `${node}: ${observer.node} observed identity ${String(observedHash)} on ${hostname} and the bundle carries ${identityHash}`,
        undefined,
        fit(
          `${name}: ${args.names.ofNode(observer.node)} observed identity ${handle(String(observedHash))}, the bundle carries ${handle(identityHash)}`,
        ),
      );
      continue;
    }
    const observedReceiptKid = text(observer.attributes['peer.receipt_key_kid']);
    if (observedReceiptKid !== document.keys.receipt.kid) {
      step.fail(
        `${node}: ${observer.node} observed receipt key ${String(observedReceiptKid)} and the document lists ${document.keys.receipt.kid}`,
        undefined,
        fit(
          `${name}: ${args.names.ofNode(observer.node)} observed receipt key ${handle(String(observedReceiptKid))}, the document lists ${handle(document.keys.receipt.kid)}`,
        ),
      );
      continue;
    }

    const pinned = args.receipts.find(
      (receipt) =>
        receipt.node === observer.node &&
        receipt.name === 'handshake.peer.tls' &&
        text(receipt.attributes['peer.hostname']) === hostname,
    );
    const fingerprint = pinned === undefined ? undefined : text(pinned.attributes['peer.tls_fingerprint']);
    if (fingerprint === undefined) {
      step.notProven(
        `${node}: ${observer.node} recorded the identity document but no TLS leaf it was pinned to, so the host binding is attested without a fingerprint`,
        undefined,
        fit(`${name}: ${args.names.ofNode(observer.node)} recorded no TLS leaf for the document it fetched`),
      );
      continue;
    }

    // "Served on that host **with that fingerprint**" is the whole of ADR-006 step 3. The leaf the
    // observer pinned has to be the leaf the node's own evidence binds to, or the observation
    // attests an identity hash and says nothing about where it was served.
    const attested = args.evidence.verified.get(node);
    if (attested !== undefined && attested.tlsFingerprint !== fingerprint) {
      step.fail(
        `${node}: ${observer.node} pinned leaf ${fingerprint} on ${hostname} and the archived evidence binds to ${attested.tlsFingerprint}`,
        undefined,
        fit(
          `${name}: ${args.names.ofNode(observer.node)} pinned leaf ${handle(fingerprint)}, the evidence binds to ${handle(attested.tlsFingerprint)}`,
        ),
      );
      continue;
    }
    step.pass(
      `${node}: identity ${identityHash} attested by observation of ${observer.node} on ${hostname}, leaf ${fingerprint}${attested === undefined ? ' (no archived evidence to compare the leaf with)' : ''}`,
    );
  }
}
