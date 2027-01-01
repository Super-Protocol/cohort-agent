import {
  hexDigest,
  type IdentityDocument,
  identityHashOf,
  publishedKeys,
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
 * One **earlier** process lifetime of a node, as a peer observed it (SUP-1430).
 *
 * Only the observations that verified and that are bound to the host by a receipt key its current
 * document publishes. A persistent session store outlives a Pod, so an observation recorded in an
 * earlier lifetime names a document that is no longer the one served — and these are what such an
 * observation is checked against.
 */
interface EarlierLifetime {
  document: IdentityDocument;
  /** The hash the observer's own `handshake.peer.identity` span records. */
  identityHash: string;
  /** The bundle key it travels under, for a finding that names the file. */
  key: string;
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
    const retiredReceipts = (document.keys.retiredReceipt ?? []).length;
    step.pass(
      `${node}: identity.json signed by receipt key ${document.keys.receipt.kid}, naming ${document.hostname}${
        retiredReceipts === 0 ? '' : `, with ${retiredReceipts} retired per-process key pair(s) of earlier lifetimes`
      }`,
    );

    const lifetimes = await earlierLifetimes({ ...params, node, hostname, key, document });

    await checkObservation({
      ...params,
      node,
      hostname,
      observers,
      document,
      identityHash: checked.identityHash,
      earlier: lifetimes,
    });
    checkSigningKey({ ...params, node, hostname, observers, document });
  }

  if (params.hosts.size === 0) {
    step.missing('the bundle names no node whose identity document could be checked');
  }

  return { documents };
}

/**
 * The observations of this host's document a peer archived in lifetimes that have ended
 * (SUP-1430).
 *
 * Since SUP-1424 a peer files what it saw under `identity/observed/<org>-<hash>.json`, one file
 * per document observed, so a bundle out of a **persistent** store carries one per process
 * lifetime the session spans — the store outlives the Pod and the keys do not. Each observation
 * is held to two things and accepted on both:
 *
 * - it verifies on its own terms, against the receipt key **it** lists — the same check the
 *   current document passes, and all the self-consistency a document has;
 * - that receipt key is one the host publishes **now**, in force or as a retired per-process key.
 *   This is what attributes the observation to the deployment rather than to whoever wrote the
 *   file: an observation is an unsigned claim one node made about another, and without this
 *   clause a bundle could carry any document at all under a host's name and have it read as that
 *   host's past.
 *
 * One that fails either is a finding, not a silence: it is a document in this bundle claiming to
 * be a deployment's, and a reader who is not told would take the lifetimes it carries as the whole
 * of the session's history.
 *
 * Nothing is read here where the bundle has no part of the node's own: `identityKeyOf` has then
 * already made the latest observation the document under check, and an observation cannot be both
 * the document and the history behind it.
 */
async function earlierLifetimes(
  args: IdentityCheckParams & { node: string; hostname: string; key: string; document: IdentityDocument },
): Promise<EarlierLifetime[]> {
  const { bundle, step, node, hostname, document } = args;
  const name = args.names.ofNode(node);
  const published = new Set(publishedKeys(document, 'receipt').map((key) => key.kid));
  const lifetimes: EarlierLifetime[] = [];

  for (const key of bundle.observedIdentities(node)) {
    // The document under check itself, where the bundle carries no part of this node's own.
    if (key === args.key) continue;
    const raw = bundle.json<unknown>(key);
    if (raw === null || raw === undefined) {
      step.fail(
        `${node}: ${key} is not JSON`,
        undefined,
        fit(`${name}: an archived observation of its document is not JSON`),
      );
      continue;
    }
    const checked = await verifyIdentityDocument({ raw });
    if (!checked.ok) {
      step.fail(
        `${node}: ${key} does not verify (${checked.reason}): ${checked.detail}`,
        undefined,
        fit(`${name}: an archived observation of its document does not verify — ${checked.reason}`),
      );
      continue;
    }
    if (checked.document.hostname !== hostname) {
      step.fail(
        `${node}: ${key} names host ${checked.document.hostname} where its receipts name ${hostname}`,
        undefined,
        fit(`${name}: an archived observation of its document names another host`),
      );
      continue;
    }
    if (!published.has(checked.document.keys.receipt.kid)) {
      step.fail(
        `${node}: ${key} is signed by receipt key ${checked.document.keys.receipt.kid}, which ${args.key} publishes neither in force nor as a retired per-process key, so nothing attributes it to ${hostname}`,
        undefined,
        fit(`${name}: an archived observation of its document names a key it does not publish`),
      );
      continue;
    }
    lifetimes.push({ document: checked.document, identityHash: checked.identityHash, key });
    // An observation of the key in force is the **running** lifetime's: a peer that fetched the
    // document before a signing-key rotation archived bytes that differ from the ones served now
    // and are the same process's. It is kept for the observation check and claims nothing about an
    // earlier Pod, so it prints no line; only one from a lifetime that has ended does.
    if (checked.document.keys.receipt.kid === document.keys.receipt.kid) continue;
    step.pass(
      `${node}: an earlier process lifetime (instance ${checked.document.instance}, receipt key ${checked.document.keys.receipt.kid}) was observed and archived in ${key}, and its key is published by ${args.key}`,
    );
  }

  return lifetimes;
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
      .filter((kid): kid is string => kid !== undefined)
      // A peer that observed a key this document **retired** observed an earlier generation of
      // this deployment's signing key, not another deployment's key: a session whose store
      // outlived a rotation carries both observations, and the retired list is what says the two
      // are one node's (ADR-010 §5.5). Only a key in neither list is the accusation below.
      .filter((kid) => !retired.includes(kid));
    if (sawSomethingElse.length > 0) {
      step.fail(
        `${node}: ${sawSomethingElse.join(', ')} was observed as its signing key on ${args.hostname} and identity.json lists ${signing.kid}`,
        undefined,
        fit(`${name}: the signing key a peer observed is not the one its document lists`),
      );
      return;
    }
    step.notProven(
      `${node}: identity.json lists signing key ${signing.kid} and no other node's receipts record having observed it on ${args.hostname}${retired.length > 0 ? ', though one records a key it has since retired' : ''}, so the key a policy set was signed with is not attested by observation here`,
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
    /** The documents of earlier lifetimes, for an observation made in one of them (SUP-1430). */
    earlier: readonly EarlierLifetime[];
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
    // The document the observer actually fetched: the one served now, or — on a session whose
    // store outlived the Pod that started it — the copy that observer archived in the lifetime it
    // made the observation in (SUP-1430). Both are this host's own signed documents, and which of
    // them an observation names is a fact about when the observation was made, not about whether
    // the binding held.
    const observed =
      observedHash === identityHash
        ? { document, identityHash }
        : args.earlier.find((lifetime) => lifetime.identityHash === observedHash);
    if (observed === undefined) {
      step.fail(
        `${node}: ${observer.node} observed identity ${String(observedHash)} on ${hostname} and the bundle carries ${identityHash}${args.earlier.length > 0 ? ` and ${args.earlier.length} archived observation(s) of earlier lifetimes, none of them that one` : ''}`,
        undefined,
        fit(
          `${name}: ${args.names.ofNode(observer.node)} observed identity ${handle(String(observedHash))}, the bundle carries ${handle(identityHash)}`,
        ),
      );
      continue;
    }
    const observedReceiptKid = text(observer.attributes['peer.receipt_key_kid']);
    if (observedReceiptKid !== observed.document.keys.receipt.kid) {
      step.fail(
        `${node}: ${observer.node} observed receipt key ${String(observedReceiptKid)} and the document it observed lists ${observed.document.keys.receipt.kid}`,
        undefined,
        fit(
          `${name}: ${args.names.ofNode(observer.node)} observed receipt key ${handle(String(observedReceiptKid))}, the document lists ${handle(observed.document.keys.receipt.kid)}`,
        ),
      );
      continue;
    }
    const lifetime =
      observed.identityHash === identityHash ? '' : ` (an earlier lifetime, instance ${observed.document.instance})`;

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
      `${node}: identity ${observed.identityHash} attested by observation of ${observer.node} on ${hostname}${lifetime}, leaf ${fingerprint}${attested === undefined ? ' (no archived evidence to compare the leaf with)' : ''}`,
    );
  }
}
