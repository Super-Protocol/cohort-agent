import {
  hexDigest,
  type IdentityDocument,
  identityHashOf,
  verifyIdentityDocument,
} from '@cohort-agent/peer-attestation';
import type { DisplayNames } from '../brief.js';
import { BUNDLE, type Bundle, messageOf } from '../bundle.js';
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
    const key = BUNDLE.identity(node);
    const raw = bundle.json<unknown>(key);
    if (raw === undefined) {
      step.missing(`${node}: ${key} is not in the bundle`);
      continue;
    }
    if (raw === null) {
      step.fail(`${node}: ${key} is not JSON`);
      continue;
    }

    const checked = await verifyIdentityDocument({ raw });
    if (!checked.ok) {
      step.fail(`${node}: ${key} does not verify (${checked.reason}): ${checked.detail}`);
      continue;
    }
    const document = checked.document;

    if (document.hostname !== hostname) {
      step.fail(`${node}: ${key} names host ${document.hostname} where its receipts name ${hostname}`);
      continue;
    }
    const attested = params.evidence.verified.get(node);
    if (attested !== undefined && hexDigest(document.evidenceDigest) !== attested.evidenceDigest) {
      step.fail(
        `${node}: ${key} names digest ${document.evidenceDigest} where the evidence attests to ${attested.evidenceDigest}`,
      );
      continue;
    }

    documents.set(node, document);
    step.pass(`${node}: identity.json signed by receipt key ${document.keys.receipt.kid}, naming ${document.hostname}`);

    await checkObservation({ ...params, node, hostname, document, identityHash: checked.identityHash });
  }

  if (params.hosts.size === 0) {
    step.missing('the bundle names no node whose identity document could be checked');
  }

  return { documents };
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
  args: IdentityCheckParams & { node: string },
  found: { archived: boolean; observed: boolean },
): string {
  const gaps = [
    ...(found.archived ? [] : ['no archived evidence']),
    ...(found.observed ? [] : ['no observed key binding']),
  ];
  // Only a node no admitted session names was refused that early. Where the bundle *had* to carry
  // the evidence, step 2's `×` line is the sentence, and this one must not call it a refusal.
  const refused = !found.archived && !found.observed && !args.evidence.required.has(args.node);
  return `${args.names.ofNode(args.node)}: ${gaps.join(', ')}${refused ? ' — refused, nothing to re-check' : ''}`;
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
    document: IdentityDocument;
    identityHash: string;
  },
): Promise<void> {
  const { step, node, hostname, document, identityHash } = args;

  let recomputed: string;
  try {
    recomputed = await identityHashOf(document);
  } catch (cause) {
    step.fail(`${node}: the identity document does not canonicalise: ${messageOf(cause)}`);
    return;
  }
  if (recomputed !== identityHash) {
    step.fail(`${node}: the identity hash is not stable over its own document`);
    return;
  }

  const observers = args.receipts.filter(
    (receipt) =>
      receipt.node !== node &&
      receipt.name === 'handshake.peer.identity' &&
      text(receipt.attributes['peer.hostname']) === hostname,
  );
  const archived = args.evidence.verified.has(node);
  if (observers.length === 0) {
    step.notProven(
      `${node}: no other node's receipts record having fetched ${hostname}'s identity document, so its key binding is not attested by observation here`,
      undefined,
      nothingRecheckedLine(args, { archived, observed: false }),
    );
    return;
  }

  // Observed, and with no archived evidence to hold the observation to. Step 2 has said so about
  // the evidence; this is the camera line that says what it means for this node, because on a frame
  // the two absences are one sentence (SUP-1287).
  if (!archived) {
    step.notProven(
      `${node}: no archived Deployment Evidence of it travels in this bundle, so the digest and the leaf its receipts name were not re-checked against a deployment`,
      undefined,
      nothingRecheckedLine(args, { archived, observed: true }),
    );
  }

  for (const observer of observers) {
    const observedHash = text(observer.attributes['peer.identity_hash']);
    if (observedHash !== identityHash) {
      step.fail(
        `${node}: ${observer.node} observed identity ${String(observedHash)} on ${hostname} and the bundle carries ${identityHash}`,
      );
      continue;
    }
    const observedReceiptKid = text(observer.attributes['peer.receipt_key_kid']);
    if (observedReceiptKid !== document.keys.receipt.kid) {
      step.fail(
        `${node}: ${observer.node} observed receipt key ${String(observedReceiptKid)} and the document lists ${document.keys.receipt.kid}`,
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
      );
      continue;
    }
    step.pass(
      `${node}: identity ${identityHash} attested by observation of ${observer.node} on ${hostname}, leaf ${fingerprint}${attested === undefined ? ' (no archived evidence to compare the leaf with)' : ''}`,
    );
  }
}
