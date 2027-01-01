import { hexDigest, type IdentityDocument, publishedKeys } from '@cohort-agent/peer-attestation';
import { type CryptoKeyRef, importPublicKey, jcs, verifyDetached } from '@cohort-agent/receipts';
import { type DisplayNames, digestHandle, fit, handle, plural } from '../brief.js';
import { BUNDLE, type Bundle, messageOf } from '../bundle.js';
import type { StepRecorder } from '../report.js';
import { nodeFactsOf, type Receipt, signaturesOf } from '../spans.js';
import type { EvidenceOutcome } from './evidence.js';

const encoder = new TextEncoder();

export interface SignatureCheckParams {
  bundle: Bundle;
  step: StepRecorder;
  /** One name per party on screen (SUP-1287). */
  names: DisplayNames;
  /** Receipts grouped by the node that wrote them. */
  byNode: ReadonlyMap<string, readonly Receipt[]>;
  documents: ReadonlyMap<string, IdentityDocument>;
  /** Step 2's outcome, so this step claims a binding to evidence only where there is evidence. */
  evidence: EvidenceOutcome;
  sessionId: string;
}

/**
 * Step 4 — every span signature verifies over `{resource, scope, span}` with its node's receipt key.
 *
 * The object re-canonicalised here is the one the bundle carries, rebuilt from the OTLP file by
 * `payloadsFromSpansFile`: in OTLP JSON a span's Resource and InstrumentationScope live outside
 * the span, so a signature over the span alone would leave the node binding — `cohort.node.*`,
 * which are Resource attributes — outside what was signed. ADR-006 decision 2 settles that, and
 * this step is where the decision is cashed in.
 *
 * Two more comparisons belong here rather than anywhere else, because they are what makes a
 * signature a statement about a deployment instead of about a key: every receipt of a node must
 * name the digest and the host its `identity.json` names, and every receipt must name this
 * session. A span signed by the right key for another session is a replayed receipt.
 *
 * ## More than one receipt key, and why that is not a loosening
 *
 * The signer is resolved by `kid` across the receipt key in force **and** the receipt keys of this
 * deployment's earlier process lifetimes, which the same document publishes as
 * `keys.retiredReceipt[]` (SUP-1430). A persistent session store outlives a Pod and keeps the
 * spans every process wrote into it; the keys are per process, so a store seven lifetimes old is
 * seven sets of spans and one published key, and six of the seven fail for no reason but their
 * age.
 *
 * Nothing is weakened by taking the list: every key in it is published by the same document, on
 * the same hostname, bound to the same evidence, and every `kid` in it has been checked to be the
 * RFC 7638 thumbprint of the key beside it. What a retired key can do is exactly what it could do
 * while it was in force — verify the spans it signed — and a `kid` that is in neither list is
 * still a span signed by a key this deployment does not publish, which is the failure this step
 * exists to print.
 */
export async function checkSignatures(params: SignatureCheckParams): Promise<void> {
  const { bundle, step } = params;

  /** The nodes whose every span verified, and how many spans that was. */
  const whole = { nodes: [] as string[], spans: 0 };

  for (const [node, receipts] of params.byNode) {
    const name = params.names.ofNode(node);
    const signatures = signaturesOf(bundle, node);
    if (signatures === undefined) {
      step.missing(
        `${node}: ${BUNDLE.signatures(node)} is not in the bundle, so no span of it is checkable`,
        undefined,
        fit(`${name}: its signatures file is not in the bundle, so no span of it is checkable`),
      );
      continue;
    }

    const document = params.documents.get(node);
    if (document === undefined) {
      step.missing(
        `${node}: no verified identity document, so there is no receipt key to check ${receipts.length} span(s) with`,
        undefined,
        fit(`${name}: no verified identity document, so ${plural(receipts.length, 'span')} cannot be checked`),
      );
      continue;
    }

    let receiptKeys: Map<string, CryptoKeyRef>;
    try {
      receiptKeys = await receiptKeysOf(document);
    } catch (cause) {
      step.fail(
        `${node}: a receipt key in identity.json is unusable: ${messageOf(cause)}`,
        undefined,
        fit(`${name}: a receipt key its identity document publishes is unusable`),
      );
      continue;
    }

    let broken = 0;
    let verifiedSpans = 0;
    /** The retired receipt keys this node's spans were actually signed with. */
    const lifetimes = new Set<string>();
    for (const receipt of receipts) {
      const jws = signatures.get(receipt.spanId);
      if (jws === undefined) {
        step.fail(
          `${node}: span ${receipt.spanId || '<no span id>'} (${receipt.name}) has no signature`,
          undefined,
          fit(`${name}: span ${handle(receipt.spanId) || '<no span id>'} (${receipt.name}) has no signature`),
        );
        broken += 1;
        continue;
      }
      // The key the signature names, out of the ones this document publishes. Resolving by `kid`
      // before verifying rather than trying each in turn is what keeps the finding below exact:
      // "signed by a key identity.json does not list" is a different sentence from "signed by a
      // key it lists, over bytes that are not these", and a reader is owed the right one.
      const signer = signerOf(jws, receiptKeys);
      if (signer === undefined) {
        step.fail(
          `${node}: span ${receipt.spanId} (${receipt.name}) was signed by ${String(kidOf(jws))}, a key identity.json does not list`,
          undefined,
          fit(
            `${name}: span ${handle(receipt.spanId)} (${receipt.name}) was signed by a key its document does not list`,
          ),
        );
        broken += 1;
        continue;
      }
      let verified: Awaited<ReturnType<typeof verifyDetached>>;
      try {
        verified = await verifyDetached(jws, encoder.encode(jcs(receipt.payload)), signer.key);
      } catch (cause) {
        step.fail(
          `${node}: span ${receipt.spanId} (${receipt.name}) could not be checked: ${messageOf(cause)}`,
          undefined,
          fit(`${name}: span ${handle(receipt.spanId)} (${receipt.name}) could not be checked`),
        );
        broken += 1;
        continue;
      }
      if (!verified.ok) {
        step.fail(
          `${node}: span ${receipt.spanId} (${receipt.name}): ${verified.reason}`,
          undefined,
          fit(`${name}: span ${handle(receipt.spanId)} (${receipt.name}): ${verified.reason}`),
        );
        broken += 1;
        continue;
      }
      verifiedSpans += 1;
      if (signer.kid !== document.keys.receipt.kid) lifetimes.add(signer.kid);
    }

    const orphans = [...signatures.keys()].filter((spanId) => !receipts.some((receipt) => receipt.spanId === spanId));
    for (const spanId of orphans) {
      step.fail(
        `${node}: a signature covers span ${spanId}, which is not in ${BUNDLE.spans(node)}`,
        undefined,
        fit(`${name}: a signature covers span ${handle(spanId)}, which its spans file does not carry`),
      );
      broken += 1;
    }

    broken += bindingFindings({ step, node, name, receipts, document, sessionId: params.sessionId });

    if (broken === 0) {
      // What the binding rests on, said exactly. The chain is span → receipt key → `identity.json`
      // → the host that document was served on → a peer's observation of it, and the *evidence*
      // link of that chain is step 2's. Where step 2 had no archived evidence to check, this line
      // must not borrow its conclusion: the digest here is one `identity.json` names, and whether
      // a deployment attested to it is a different sentence.
      const attested = params.evidence.verified.has(node);
      step.pass(
        `${node}: ${receipts.length} span signature(s) verify with receipt key ${document.keys.receipt.kid}${
          lifetimes.size === 0
            ? ''
            : ` and ${lifetimes.size} retired receipt key(s) of earlier process lifetimes (${[...lifetimes].join(', ')})`
        }, bound to ${
          attested ? 'evidence' : 'the digest identity.json names,'
        } ${hexDigest(document.evidenceDigest)} on ${document.hostname}${attested ? '' : ' (not re-checked: no archived evidence)'}`,
      );
    }

    // Counted per span rather than per node, so a frame adds up: one tampered receipt out of 341
    // reads as "340 verify" over a `×` line naming the one that did not, not as a node's whole file
    // dropping out of the count.
    if (verifiedSpans > 0) {
      whole.nodes.push(node);
      whole.spans += verifiedSpans;
    }
  }

  // One line for the lot on camera, because the closing scene's claim is about the session and not
  // about any one node: every span of it is signed, and every signing key is bound to a deployment
  // somebody attested to. Where a node's evidence was never archived the line says so by counting
  // — five nodes signed, four of them re-checked — rather than letting the other four carry it.
  if (whole.nodes.length > 0) {
    const attested = whole.nodes.filter((node) => params.evidence.verified.has(node)).length;
    step.headline(
      attested === whole.nodes.length
        ? `${whole.spans} span signatures verify, each bound to its node's evidence`
        : `${whole.spans} span signatures verify, bound to each node's digest, ${attested} of ${whole.nodes.length} re-checked against evidence`,
    );
  }

  if (params.byNode.size === 0) {
    step.missing('the bundle carries no spans file, so there is no signature to check');
  }
}

/**
 * Every receipt key a node's document publishes, by `kid` (SUP-1430).
 *
 * The one in force and the ones its earlier process lifetimes published. Imported once per node
 * rather than per span: a session of a few hundred spans would otherwise re-import the same key a
 * few hundred times, and the storyboard's last scene is a second long.
 *
 * A key that does not import at all throws, which the caller turns into one finding for the node:
 * a document publishing an unusable key is a defect of the document, and printing it once per span
 * would bury the spans.
 */
async function receiptKeysOf(document: IdentityDocument): Promise<Map<string, CryptoKeyRef>> {
  const keys = new Map<string, CryptoKeyRef>();
  for (const entry of publishedKeys(document, 'receipt')) {
    // `verifyIdentityDocument` has already held every one of these `kid`s to the thumbprint of the
    // key beside it, in step 3, which is what makes keying by `kid` here a lookup and not a claim.
    keys.set(entry.kid, await importPublicKey(entry.jwk));
  }
  return keys;
}

/** The `kid` a compact or detached JWS names, without verifying anything. */
function kidOf(jws: string): string | undefined {
  const header = jws.split('.')[0];
  if (header === undefined || header.length === 0) return undefined;
  try {
    const parsed = JSON.parse(Buffer.from(header, 'base64url').toString('utf8')) as { kid?: unknown };
    return typeof parsed.kid === 'string' ? parsed.kid : undefined;
  } catch {
    return undefined;
  }
}

/** The published key a signature names, or nothing where it names none of them. */
function signerOf(
  jws: string,
  keys: ReadonlyMap<string, CryptoKeyRef>,
): { kid: string; key: CryptoKeyRef } | undefined {
  const kid = kidOf(jws);
  if (kid === undefined) return undefined;
  const key = keys.get(kid);
  return key === undefined ? undefined : { kid, key };
}

/** The node binding and the session binding every receipt carries as Resource attributes. */
function bindingFindings(args: {
  step: StepRecorder;
  node: string;
  /** The node, as the frame calls it. */
  name: string;
  receipts: readonly Receipt[];
  document: IdentityDocument;
  sessionId: string;
}): number {
  const { step, node, name, receipts, document } = args;
  const expectedDigest = hexDigest(document.evidenceDigest);
  let broken = 0;

  for (const receipt of receipts) {
    const facts = nodeFactsOf(receipt);
    if (hexDigest(facts.evidenceDigest ?? '') !== expectedDigest) {
      step.fail(
        `${node}: span ${receipt.spanId} (${receipt.name}) names evidence ${String(facts.evidenceDigest)} where identity.json names ${document.evidenceDigest}`,
        undefined,
        fit(
          `${name}: span ${handle(receipt.spanId)} names evidence ${digestHandle(String(facts.evidenceDigest))}, its document names ${digestHandle(document.evidenceDigest)}`,
        ),
      );
      broken += 1;
      break;
    }
    if (facts.evidenceHost !== document.hostname) {
      step.fail(
        `${node}: span ${receipt.spanId} (${receipt.name}) names host ${String(facts.evidenceHost)} where identity.json names ${document.hostname}`,
        undefined,
        fit(`${name}: span ${handle(receipt.spanId)} names another host than its identity document does`),
      );
      broken += 1;
      break;
    }
    if (facts.sessionId !== args.sessionId) {
      step.fail(
        `${node}: span ${receipt.spanId} (${receipt.name}) belongs to session ${String(facts.sessionId)}, not to ${args.sessionId}`,
        undefined,
        fit(`${name}: span ${handle(receipt.spanId)} belongs to another session`),
      );
      broken += 1;
      break;
    }
  }

  return broken;
}
