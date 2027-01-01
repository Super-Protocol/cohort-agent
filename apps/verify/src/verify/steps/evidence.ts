import { encodeSignerBinding, hexDigest } from '@cohort-agent/peer-attestation';
import { X509Certificate } from '@peculiar/x509';
import {
  type DeploymentEvidencePayload,
  sha256Fingerprint,
  type TrustedRoot,
  type VerifyResult,
  verifyHostname,
} from '@super-protocol/swarm-attestation';
import { verifyRootCertificate } from '../../pin-root/root-quote.js';
import { sameKey, type TrustAnchor } from '../anchor.js';
import {
  type DisplayNames,
  digestHandle,
  evidenceLine,
  fit,
  handle,
  nodesLine,
  nothingRechecked,
  plural,
} from '../brief.js';
import { BUNDLE, type Bundle, messageOf } from '../bundle.js';
import type { StepRecorder } from '../report.js';
import { admittedBy, type LoadedTrust, trustInForceAcross } from '../trust.js';
import { reportIdentityProvider } from './identity-provider.js';

/** How far outside the session window a bundle's `issuedAt` may fall. Producers re-sign every 60 s. */
const SESSION_WINDOW_SLACK_MS = 5 * 60_000;

/**
 * How long after it was minted a peer could still have been admitted on this
 * evidence (SUP-1458).
 *
 * The span a digest decision is resolved over, and a span rather than an instant
 * because the two ends of that comparison are two clocks: `issuedAt` is the
 * **checked node's**, written by its producer when it minted the bundle, and a
 * trust generation's `at` is the **admitting organization's**, written when its
 * officer applied. Neither converts to the other, and `issuedAt` alone is up to
 * the producer's re-signing interval older than the moment the peer actually saw
 * it — around a re-signed pack that is enough to pick the chain the node had
 * already left.
 *
 * Five minutes because that is the age at which a deployment's own verifier
 * refuses an evidence bundle (`apps/verify/src/pin-root/pin-root.ts`,
 * `maxBundleAge`): nothing was ever admitted on evidence staler than it, so
 * nothing outside this span can have been the list in force for this exchange.
 */
const EVIDENCE_PRESENTABLE_MS = 5 * 60_000;

export interface EvidenceCheckParams {
  bundle: Bundle;
  step: StepRecorder;
  /** One name per party on screen (SUP-1287). */
  names: DisplayNames;
  trusts: readonly LoadedTrust[];
  /** The officer keys and pinned roots this bundle is held to, from outside it. */
  anchor: TrustAnchor;
  /** The nodes to check, and the hostname each one's part names. */
  hosts: ReadonlyMap<string, string>;
  /**
   * The nodes whose evidence bundle the session's own receipts make **required**: a node that took
   * part in an admitted session. A peer that was BLOCKED before any evidence could be archived —
   * Lab C in the storyboard — is legitimately not among them, and that is the rule rather than a
   * special case for a name.
   */
  requiredNodes: ReadonlySet<string>;
  /** `false` keeps the TCB, revocation, registry and MAA clauses unevaluated (ADR-006, SUP-1268). */
  collateral: boolean;
  window: { startedAt: number; endedAt: number };
}

/** What a node's own line on the frame claims, kept so the four of them can fold to one. */
interface NodeOnFrame {
  hardwareBound: boolean;
  digest: string;
}

export interface VerifiedNode {
  hostname: string;
  evidenceDigest: string;
  cloud: string;
  rootFingerprint: string;
  /** `sha256/<base64url>` of the TLS leaf the evidence binds to — what step 3 compares against. */
  tlsFingerprint: string;
}

export interface EvidenceOutcome {
  /** Nodes whose evidence verified, by node name, with what it attests to. */
  verified: Map<string, VerifiedNode>;
  /**
   * The nodes an admitted session makes an evidence bundle required for.
   *
   * Carried out of the step so that a later one can tell the two absences apart: a node refused
   * before anything was archived is "refused, nothing to re-check", and a node that took part in an
   * admitted session and brought no evidence is a bundle with a part left out.
   */
  required: ReadonlySet<string>;
  /** The roots the anchor pins and the bundle carries. Step 9 uses this very list. */
  roots: readonly TrustedRoot[];
}

/**
 * Step 2 — for every node, the archived Deployment Evidence against the pinned roots.
 *
 * Everything the platform's verifier would do at session time, re-run over the bytes the bundle
 * archived: the certificate chain terminates in a root this organization's officer pinned, the
 * JWS verifies, the `certFingerprint` inside it is the fingerprint of the TLS leaf stored beside
 * it, the signer's certificate proves measured hardware, and the digest is one the organization
 * that admitted this node approved for that cloud build.
 *
 * The evidence is replayed, never re-fetched. A second fetch would be a second observation of a
 * host that is allowed to change between the two, which is the gap peer attestation exists to
 * close — and after the deployments are gone there is nothing to fetch at all, which is the
 * offline mode the storyboard's last scene depends on.
 *
 * The root's own TEE quote is the one clause an offline run cannot finish: `attestation-wasm`
 * fetches Intel's collateral inside the WASM module and does not hand the bytes back, so a pack
 * cannot carry them (SUP-1268). What runs offline is the quote's integrity and its binding to the
 * root's key; the rest is printed as not proven, together with the pin-time verdict the officer
 * signed, rather than quietly counted as a pass.
 */
export async function checkEvidence(params: EvidenceCheckParams): Promise<EvidenceOutcome> {
  const { step } = params;
  const verified: EvidenceOutcome['verified'] = new Map();

  anchorTrustSections(params);

  const gaps: QuoteGap[] = [];
  const roots = await pinnedRoots(params, gaps);
  foldQuoteGaps(step, gaps);
  if (roots.length === 0 && params.hosts.size > 0) {
    step.missing('the bundle pins no cloud root, so no evidence bundle can be checked against one');
  }

  const chains = { pinned: 0, unpinned: 0 };
  const onFrame: NodeOnFrame[] = [];
  for (const [node, hostname] of params.hosts) {
    await checkNode({ ...params, node, hostname, roots, verified, chains, onFrame });
  }

  // The four node lines as one, for the frame that cannot hold four.
  //
  // Second to fold, after the exchanges: these four are what the closing scene is actually about,
  // so they are the last enumeration to give up its instances and the first thing a reader looks
  // for. The collapsed line keeps all three facts of the lines it stands for — how many nodes,
  // whether their signers are bound to measured hardware, which digest was approved — because a
  // bundle whose nodes disagree about any of them is a bundle a collapsed line may not round off
  // (SUP-1290).
  if (onFrame.length > 0) step.collapse('nodes', nodesLine(onFrame));

  // The clause the per-node lines no longer repeat: a root is pinned per cloud, four nodes of two
  // clouds said it four times, and the camera has better uses for those characters. Said once, over
  // the nodes it is true of — "every" only when no node's evidence chained anywhere else.
  if (roots.length > 0 && chains.pinned > 0) {
    step.headline(
      chains.unpinned === 0
        ? `${plural(roots.length, 'cloud root')} pinned by their officers, every node's evidence chains to one`
        : `${plural(roots.length, 'cloud root')} pinned by their officers, ${chains.pinned} of ${chains.pinned + chains.unpinned} nodes' evidence chaining to one`,
      { pinned: chains.pinned, unpinned: chains.unpinned },
    );
  }

  if (params.hosts.size === 0) {
    step.missing('the bundle names no node whose evidence could be checked');
  }

  return {
    verified,
    required: params.requiredNodes,
    roots: roots.map((root) => ({ name: root.name, pem: root.pem })),
  };
}

/**
 * Every organization's trust section against what the repository publishes about it.
 *
 * This is the step that makes the officer signature mean something. `TrustStore.load` has already
 * checked that the section verifies under the key it carries; here the question is whether that key
 * is the one the public repository names, and whether the roots the officer pinned are the roots
 * the repository published. Without it a bundle is self-anchored: one party's pack, officer key,
 * root and evidence agree with each other and with nothing else.
 */
function anchorTrustSections(params: EvidenceCheckParams): void {
  const { step, trusts, anchor } = params;

  for (const organization of params.hosts.keys()) {
    if (!trusts.some((trust) => trust.organization === organization)) {
      step.missing(
        `${organization}: ${BUNDLE.approvedDigests(organization)} is not in the bundle`,
        undefined,
        fit(`${params.names.ofNode(organization)}: its officer-signed trust section is not in the bundle`),
      );
    }
  }

  for (const trust of trusts) {
    const published = anchor.organizations.get(trust.organization);
    if (published === undefined) {
      step.fail(
        `${anchor.directory} publishes no organization "${trust.organization}"`,
        undefined,
        fit(`${params.names.ofNode(trust.organization)}: the trust anchor publishes no organization of that name`),
      );
      continue;
    }
    if (published.officer.kid !== trust.officer.kid || !sameKey(published.officer.jwk, trust.officer.jwk)) {
      step.fail(
        `trust section of ${trust.organization} is signed by ${trust.officer.kid}, a key ${anchor.directory} does not publish for it`,
        undefined,
        fit(
          `${params.names.ofNode(trust.organization)}: its trust section is signed by a key the trust anchor does not publish`,
        ),
      );
      continue;
    }
    /* **Every** chain the bundle publishes, not only the section above
       (SUP-1458). A re-signed pack starts a new chain, and the node publishes the
       one it superseded beside the one in force — each anchored at an officer key
       the node itself publishes. Checking such a chain against the very key it
       came with is a node agreeing with itself, which is the one thing a chain
       must not be able to mean, and its sections reach the approvals, the peers
       and the roots a later step reads. So each one is held to the repository
       exactly as the bundle's own section is, once per chain. On a deployment that
       re-signs with the same officer — which is every rollout — they are all one
       key and this says nothing new. */
    const unanchored = trust.officers.filter(
      (officer) => officer.kid !== published.officer.kid || !sameKey(published.officer.jwk, officer.jwk),
    );
    if (unanchored.length > 0) {
      for (const officer of unanchored) {
        step.fail(
          `${trust.organization} publishes a trust chain anchored at officer ${officer.kid}${officer.supersededAt === undefined ? '' : `, superseded at ${officer.supersededAt}`}, a key ${anchor.directory} does not publish for it`,
          undefined,
          fit(
            `${params.names.ofNode(trust.organization)}: a trust chain it published is anchored on a key the trust anchor does not publish`,
          ),
        );
      }
      continue;
    }
    step.pass(
      `trust section of ${trust.organization} signed by officer ${trust.officer.kid}, published in ${anchor.directory}`,
    );

    /* A session whose store outlived a re-signing of the pack (SUP-1458).
       The officer-signed section above is the one the store was **opened** under
       — a bundle is append-only, so it cannot be replaced — and the chain in
       force is the one the node re-anchored to afterwards. Both are true about
       their own moment, and this is the sentence that says so; the officer keys of
       both are anchored above. */
    const reanchored = trust.reanchored;
    if (reanchored !== undefined) {
      step.pass(
        `${trust.organization} re-signed its pack during this session's lifetime: the chain it ran under until ${reanchored.supersededAt} is published beside the one in force, and each exchange is checked against the generation in force when it happened`,
      );
    }

    /* Which of the two the digest decisions below were checked against, said
       rather than left to be inferred from the presence of the line after it
       (SUP-1452). A bundle from a deployment that applies nothing is the normal
       case and the officer's own section is the whole of its trust; a reader is
       owed the difference in one word either way. */
    const incomplete = trust.incomplete;
    if (incomplete !== undefined) {
      step.missing(
        `${trust.organization} records trust generation ${incomplete.generation} in ${BUNDLE.trustProvenance(trust.organization)} and ${incomplete.key} is not in the bundle, so the trust this session's digest decisions were taken under is not here`,
        undefined,
        fit(
          `${params.names.ofNode(trust.organization)}: the trust generation in force during this session is not in the bundle`,
        ),
      );
    } else if (trust.applied === undefined) {
      step.pass(
        `digest decisions of ${trust.organization} checked against the officer-signed section: this deployment applied no trust generation`,
      );
    }

    /* An organization that approved or revoked a version through its console
       (ADR-010 §4.4). The section the digests below were checked against is that
       generation, and `loadTrustSections` has already held it to an unbroken
       chain of records back to the officer's own section — so what is left to say
       is which provider authenticated whoever applied it, and whether that
       provider's own deployment is attested. The same two sentences step 5a says
       about an applied boundary, about the other signed document. */
    const applied = trust.applied;
    if (applied !== undefined) {
      step.pass(
        `trust of ${trust.organization} at generation ${applied.generation} (${applied.trustHash}): applied through the console by an officer, authorized by ${applied.issuer ?? 'an unnamed issuer'} (identity attested by the identity provider, not by hardware); signed by ${applied.signerKid}`,
      );
      /* The same three answers step 5a gives about the other signed document,
         through the one function both of them say them with (SUP-1422). */
      reportIdentityProvider({
        step,
        organization: trust.organization,
        name: params.names.ofNode(trust.organization),
        observed: applied.idpEvidenceDigest,
        pinned: trust.store.identityProvider,
        chain: 'the applied trust chain',
      });
    }

    /* Every root either lifetime's officer pinned, not only the list in force at
       the end of the session (SUP-1458): a root an officer pinned is a root the
       repository has to publish, whichever generation pinned it, and the evidence
       of the lifetime it was pinned in chains to it. */
    for (const root of trust.rootsEver) {
      const anchored = published.rootFingerprints.get(root.cloud) ?? [];
      if (anchored.length === 0) {
        // Not a refuted claim: the anchor simply has nothing to say about this cloud yet. A
        // recording closes it by committing the deployed packs, whose roots are pinned and frozen.
        step.missing(
          `${anchor.directory} pins no root for cloud ${root.cloud}, so ${trust.organization}'s root ${root.fingerprint} is anchored by its own officer signature alone`,
          undefined,
          fit(
            `${params.names.ofNode(trust.organization)}: the trust anchor pins no root for cloud ${root.cloud}, only its officer did`,
          ),
        );
        continue;
      }
      if (!anchored.includes(root.fingerprint)) {
        step.fail(
          `${trust.organization} pins root ${root.fingerprint} for cloud ${root.cloud}, which ${anchor.directory} does not publish`,
          undefined,
          fit(
            `${params.names.ofNode(trust.organization)}: it pins root ${handle(root.fingerprint)} for ${root.cloud}, which the trust anchor does not`,
          ),
        );
      }
    }
  }
}

interface PinnedRootPem extends TrustedRoot {
  cloud: string;
  pem: string;
  /** `sha256/<base64url>` of the DER, as a pack records it. */
  fingerprint: string;
}

/**
 * The roots in `trust/`, each one checked against the officer-signed entry that pinned it.
 *
 * A PEM in the bundle that no verified trust section pins is refused rather than trusted: it
 * would otherwise be a root a reader supplies to themselves, and "verified against the root that
 * came with the bundle" is the one sentence this tool must not be able to say.
 */
async function pinnedRoots(params: EvidenceCheckParams, gaps: QuoteGap[]): Promise<PinnedRootPem[]> {
  const { bundle, step, trusts } = params;
  const roots: PinnedRootPem[] = [];

  for (const rootName of bundle.rootNames) {
    const pem = bundle.text(BUNDLE.root(rootName));
    if (pem === undefined) continue;

    let fingerprint: string;
    try {
      fingerprint = await sha256Fingerprint(new Uint8Array(new X509Certificate(pem).rawData));
    } catch (cause) {
      step.fail(
        `${BUNDLE.root(rootName)} does not parse as a certificate: ${messageOf(cause)}`,
        undefined,
        fit(`root ${rootName} does not parse as a certificate`),
      );
      continue;
    }

    // Which cloud this root is for is the signed pack's answer, not the file name's.
    const pinnedBy = trusts.filter((trust) => trust.rootsEver.some((root) => root.fingerprint === fingerprint));
    const cloud = pinnedBy.flatMap((trust) => trust.rootsEver).find((root) => root.fingerprint === fingerprint)?.cloud;
    if (pinnedBy.length === 0 || cloud === undefined) {
      step.fail(
        `${BUNDLE.root(rootName)} (${fingerprint}) is pinned by no officer-signed trust section in this bundle`,
        undefined,
        fit(`root ${rootName} ${handle(fingerprint)} is pinned by no officer-signed trust section here`),
      );
      continue;
    }

    roots.push({ cloud, name: rootName, pem, fingerprint });
    step.pass(`root for ${cloud} ${fingerprint} pinned by ${pinnedBy.map((trust) => trust.organization).join(', ')}`);
    await checkRootQuote({ ...params, rootName, cloud, pem, pinnedBy, gaps });
  }

  return roots;
}

/**
 * A clause of a root quote this run did not reach, as the default form groups them.
 *
 * One line per *reason*, not one per root: six roots of the same two clouds carry the same gap for
 * the same reason, and six lines saying so is six lines the closing scene does not have. The reason
 * and the count stay on screen; which root, and the OID, are in `--verbose` (SUP-1287).
 */
interface QuoteGap {
  camera: string;
}

function foldQuoteGaps(step: StepRecorder, gaps: readonly QuoteGap[]): void {
  const counts = new Map<string, number>();
  for (const gap of gaps) counts.set(gap.camera, (counts.get(gap.camera) ?? 0) + 1);
  // Printed by both forms: the reason and the count are the whole of what this says, and
  // `--verbose` has the per-root lines above it. The reason is also the fold key the per-root
  // lines name, so the suite can check that this line reached the frame (SUP-1289).
  for (const [camera, roots] of counts)
    step.notProven(`${camera}, ${plural(roots, 'root')}`, { roots }, undefined, camera);
}

/** The two reasons a root quote goes unfinished, and the folds the per-root lines name. */
const NO_TEE_EVIDENCE = 'Root quotes: no TEE evidence to re-check, the pin-time verdict stands';
const COLLATERAL_GAP = 'Root TCB status, revocation and registry: not proven offline (--collateral)';

/** The root's embedded TEE quote, re-checked as far as this run can, against the pin-time verdict. */
async function checkRootQuote(args: {
  bundle: Bundle;
  step: StepRecorder;
  collateral: boolean;
  rootName: string;
  cloud: string;
  pem: string;
  pinnedBy: readonly LoadedTrust[];
  gaps: QuoteGap[];
}): Promise<void> {
  const { bundle, step, pem } = args;
  // The file's own name, not the cloud's: a cloud may have several roots during a rotation, and
  // four lines all saying "root quote for recording-cloud-2" would not tell them apart.
  const cloud = args.rootName;
  const quoteFile = BUNDLE.rootQuote(args.rootName);
  const recorded = bundle.json<Record<string, unknown>>(quoteFile);
  if (recorded === undefined) {
    step.notProven(
      `${quoteFile} is not in the bundle, so the pin-time quote verdict is not here to compare with`,
      undefined,
      fit(`root ${cloud}: no pin-time quote verdict in the bundle to compare with`),
    );
  } else if (recorded === null) {
    step.fail(`${quoteFile} is not JSON`, undefined, fit(`the pin-time quote verdict for root ${cloud} is not JSON`));
  }

  const verdict = await verifyRootCertificate(pem, { collateral: args.collateral });
  if (!verdict.ok) {
    // A root with no embedded quote cannot be re-checked here at all. That is a limit of the
    // bundle rather than a refuted claim, and the officer-signed pin-time verdict beside it is
    // still what admitted the root — so it is printed as not proven, with the reason.
    if (/no TEE evidence/.test(verdict.error)) {
      args.gaps.push({ camera: NO_TEE_EVIDENCE });
      step.notProven(`root quote for ${cloud}: not re-checked — ${verdict.error}`, undefined, false, NO_TEE_EVIDENCE);
    } else {
      step.fail(
        `root quote for ${cloud}: ${verdict.error}`,
        undefined,
        fit(`root quote for ${cloud} — ${verdict.error}`),
      );
    }
    return;
  }

  const evaluated = Object.entries(verdict.checks).filter(([, value]) => value !== 'not-evaluated');
  const broken = evaluated.filter(([, value]) => value !== true).map(([clause]) => clause);
  if (broken.length > 0) {
    step.fail(
      `root quote for ${cloud} (${verdict.kind}): ${broken.join(', ')} did not hold`,
      undefined,
      fit(`root quote for ${cloud}: ${broken.join(', ')} did not hold`),
    );
    return;
  }
  step.pass(`root quote for ${cloud} (${verdict.kind}): ${evaluated.map(([clause]) => clause).join(', ')} re-verified`);

  const unevaluated = Object.entries(verdict.checks)
    .filter(([, value]) => value === 'not-evaluated')
    .map(([clause]) => clause);
  if (unevaluated.length > 0) {
    args.gaps.push({ camera: COLLATERAL_GAP });
    step.notProven(
      `root quote for ${cloud}: ${unevaluated.join(', ')} need Intel's collateral, the measurement registry and MAA (SUP-1268)`,
      { pinTimeVerdict: recorded ?? null },
      false,
      COLLATERAL_GAP,
    );
  }
}

async function checkNode(
  args: EvidenceCheckParams & {
    node: string;
    hostname: string;
    roots: readonly PinnedRootPem[];
    verified: EvidenceOutcome['verified'];
    /** Counted for the one line that states the root pinning for the run. */
    chains: { pinned: number; unpinned: number };
    /** Collected for the one line the per-node lines fold to (SUP-1290). */
    onFrame: NodeOnFrame[];
  },
): Promise<void> {
  const { bundle, step, node, hostname, roots } = args;

  const required = args.requiredNodes.has(node);
  /* The copy this bundle carries and the leaf it was fetched over, which is the
     node's own `evidence/<node>.bundle.json` where a part archived one and
     otherwise the latest observation a responder archived of it calling in
     (SUP-1453). Resolved as a pair: a bundle and a leaf from two different
     observations would be a pair nothing ever served. */
  const { bundle: bundleFile, leaf: leafFile } = bundle.evidenceKeysOf(node);
  const evidenceText = bundle.text(bundleFile);
  if (evidenceText === undefined) {
    const line = `${node}: ${bundleFile} is not in the bundle, so its Deployment Evidence cannot be re-checked`;
    // Required for a node that took part in an admitted session; legitimately absent for one that
    // was refused before there was anything to archive, which is the storyboard's Lab C.
    //
    // On camera the absence is said once, by step 3, together with whether any peer observed this
    // node's key binding: both are the same fact about the same node — nothing of it was re-checked
    // here — and ADR-001's "refused, nothing to re-check" is one sentence, not two (SUP-1287).
    if (required) {
      step.missing(
        line,
        undefined,
        fit(`${args.names.ofNode(node)}: no archived Deployment Evidence of it travels in this bundle`),
      );
    } else {
      step.notProven(
        `${line} (no receipt records an admitted session with it)`,
        undefined,
        false,
        nothingRechecked(node),
      );
    }
    return;
  }

  try {
    JSON.parse(evidenceText);
  } catch (cause) {
    step.fail(
      `${node}: ${bundleFile} is not JSON: ${messageOf(cause)}`,
      undefined,
      fit(`${args.names.ofNode(node)}: its archived Deployment Evidence is not JSON`),
    );
    return;
  }

  const leafPem = bundle.text(leafFile);
  let observedTlsFingerprint: string | undefined;
  if (leafPem === undefined) {
    const line = `${node}: ${leafFile} is not in the bundle, so the binding to an observed TLS leaf rests on what the producer asserted`;
    const camera = fit(
      `${args.names.ofNode(node)}: no archived TLS leaf, the binding rests on what the producer asserted`,
    );
    if (required) step.missing(line, undefined, camera);
    else step.notProven(line, undefined, camera);
  } else {
    try {
      observedTlsFingerprint = await sha256Fingerprint(new Uint8Array(new X509Certificate(leafPem).rawData));
    } catch (cause) {
      step.fail(
        `${node}: ${leafFile} does not parse: ${messageOf(cause)}`,
        undefined,
        fit(`${args.names.ofNode(node)}: its archived TLS leaf does not parse`),
      );
      return;
    }
  }

  if (roots.length === 0) return;

  let result: VerifyResult;
  try {
    result = await verifyHostname({
      hostname,
      ...(observedTlsFingerprint === undefined ? {} : { observedTlsFingerprint }),
      trustedRoots: roots.map((root) => ({ name: root.name, pem: root.pem })),
      requireHardwareBoundSigner: true,
      // Replayed, never re-fetched: the host may be gone, and a second observation of a host
      // that is allowed to change is not the observation the session made.
      fetcher: replay(`https://${hostname}/.well-known/swarm-evidence`, evidenceText),
      // The chain's own validity is judged at the moment the session ran, not at the moment a
      // sceptic reads the bundle: a certificate that has expired since is not a session that
      // was unattested. Freshness is the session-window check below.
      now: new Date(args.window.endedAt),
    });
  } catch (cause) {
    step.fail(
      `${node}: the platform verifier threw: ${messageOf(cause)}`,
      undefined,
      fit(`${args.names.ofNode(node)}: the platform verifier threw — ${messageOf(cause)}`),
    );
    return;
  }

  if (!result.ok) {
    step.fail(
      `${node}: evidence does not verify (${result.stage}): ${result.reason}`,
      undefined,
      fit(`${args.names.ofNode(node)}: its Deployment Evidence does not verify (${result.stage}) — ${result.reason}`),
    );
    return;
  }
  if (result.kind !== 'DeploymentEvidence') {
    step.fail(
      `${node}: ${hostname} publishes ${result.kind}, not deployment evidence`,
      undefined,
      fit(`${args.names.ofNode(node)}: ${hostname} publishes ${result.kind}, not deployment evidence`),
    );
    return;
  }

  const payload = result.payload as DeploymentEvidencePayload;
  const issuedAt = Date.parse(payload.issuedAt);
  if (Number.isNaN(issuedAt)) {
    step.fail(
      `${node}: the evidence carries no readable issuedAt`,
      undefined,
      fit(`${args.names.ofNode(node)}: its evidence carries no readable issuedAt`),
    );
  } else if (
    issuedAt < args.window.startedAt - SESSION_WINDOW_SLACK_MS ||
    issuedAt > args.window.endedAt + SESSION_WINDOW_SLACK_MS
  ) {
    step.fail(
      `${node}: the evidence was issued at ${payload.issuedAt}, outside the session window ${new Date(args.window.startedAt).toISOString()}..${new Date(args.window.endedAt).toISOString()}`,
      undefined,
      fit(`${args.names.ofNode(node)}: its evidence was issued outside the session window`),
    );
  }

  if (!result.signerBinding.hardwareBound) {
    step.fail(
      `${node}: evidence signer is ${encodeSignerBinding(result.signerBinding)}, not bound to measured hardware`,
      undefined,
      fit(`${args.names.ofNode(node)}: its evidence signer is not bound to measured hardware`),
    );
  }

  const matched = roots.find((root) => root.fingerprint === result.matchedRoot.fingerprint);
  if (matched === undefined) args.chains.unpinned += 1;
  else args.chains.pinned += 1;
  const digest = hexDigest(payload.evidenceDigest);
  if (digest === '') {
    step.fail(
      `${node}: evidence digest ${String(payload.evidenceDigest)} is neither hex nor sha256/<base64url>`,
      undefined,
      fit(`${args.names.ofNode(node)}: its evidence digest is neither hex nor sha256/<base64url>`),
    );
    return;
  }

  const admitters = admittedBy(args.trusts, hostname);
  if (admitters.length === 0) {
    step.notProven(
      `${node}: no trust section in this bundle lists ${hostname} as an approved peer`,
      undefined,
      fit(`${args.names.ofNode(node)}: no trust section in this bundle lists it as an approved peer`),
    );
  }
  let approvedAnywhere = false;
  for (const trust of admitters) {
    /* An organization whose trust in force is not in the bundle decides nothing
       here (SUP-1452).

       The list that *is* in the bundle is not the one this node took its digest
       decisions under, so neither answer it gives may be reported: a peer
       admitted under the missing generation would be failed as though the bundle
       had been tampered with, and a peer that generation revoked would be passed
       as approved. `anchorTrustSections` has already written the one true
       sentence — the generation in force is not here — and that is a missing part,
       not a refuted claim. A forged or broken chain is a different thing and
       still FAILS, because `loadTrustSections` refuses such a section outright
       rather than reporting a gap. */
    if (trust.incomplete !== undefined) continue;

    /* The generations in force while this evidence could have been presented, not
       the one in force when the session ended (SUP-1458). A session whose receipts
       span a re-signed pack ran under more than one trust section, and each of its
       exchanges was admitted or refused by the one in force at the time — the rule
       SUP-1452 established, applied across the re-anchoring it did not know about.
       Empty on a bundle that publishes no history, where the section in force is
       the only one there has ever been. */
    const spanned = trustInForceAcross(trust, issuedAt, issuedAt + EVIDENCE_PRESENTABLE_MS);
    const gap = spanned.find((generation) => generation.store === undefined);
    if (gap !== undefined) {
      /* The same reading as `trust.incomplete`, at the granularity of one
         exchange: a list this decision could have been taken under is not here, so
         neither answer it would give may be reported. */
      step.notProven(
        `${node}: ${trust.organization} could have taken this decision under trust generation ${gap.generation} (${gap.trustHash}), whose section is not in the bundle`,
        undefined,
        fit(
          `${args.names.ofNode(node)}: a trust generation ${args.names.ofNode(trust.organization)} could have admitted it under is not in the bundle`,
        ),
      );
      continue;
    }
    /* Only the generations that list this host at all: one that never named it
       has nothing to say about its version, and a span that crossed the apply
       which added it would otherwise read as a refusal by the generation before. */
    const listing = spanned.filter((generation) => generation.peers.some((peer) => peer.hostname === hostname));
    const newest = listing.at(-1);
    const store = newest?.store ?? trust.store;
    const entry = (newest?.peers ?? trust.peers).find((peer) => peer.hostname === hostname);
    if (entry === undefined) continue;
    if (matched !== undefined && entry.cloud !== matched.cloud) {
      step.fail(
        `${node}: ${trust.organization} approves ${hostname} on cloud ${entry.cloud} and the evidence chains to the root of ${matched.cloud}`,
        undefined,
        fit(
          `${args.names.ofNode(node)}: approved on cloud ${entry.cloud} and chaining to the root of ${matched.cloud}`,
        ),
      );
      continue;
    }
    const approved = store.approvedDigests(hostname, entry.cloudBuild);
    /* Approved by any generation the span covers, and named when it is not the
       newest of them. The span is bounded, which is what makes this narrower than
       "approved at some point in this deployment's history": an approval the
       organization had already withdrawn when the evidence was minted, and one it
       only made later, are both outside it. */
    const approvedIn = listing.find(
      (generation) => generation.store?.approvedDigests(hostname, entry.cloudBuild).includes(digest) === true,
    );
    if (approvedIn !== undefined && approvedIn !== newest) {
      step.pass(
        `${node} (${hostname}): evidence ${digest} approved by ${trust.organization} at trust generation ${approvedIn.generation} (${approvedIn.trustHash}), which was in force while this evidence could have been presented`,
      );
    }
    if (approved.includes(digest) || approvedIn !== undefined) {
      const line = `${node} (${hostname}): evidence ${digest} approved by ${trust.organization} for cloud build ${entry.cloudBuild}, signer ${encodeSignerBinding(result.signerBinding)}`;
      // One line per node in the short form, and one per approving organization in the long one.
      // Every organization that admitted this node is its own statement and all of them are
      // checked; the closing scene is about the node, and four ways of saying so would bury the
      // rest of the transcript.
      //
      // What the camera line keeps is the three facts a sceptic came for — the signer is bound to
      // measured hardware, the chain ends in a root an officer pinned, and the digest is the one
      // approved — against the node and the host they are true of. Which organizations approved it,
      // for which cloud build, and the other 52 characters of the digest are in `--verbose`.
      if (approvedAnywhere) step.pass(line);
      else {
        step.headline(
          line,
          undefined,
          evidenceLine({
            address: args.names.address(node),
            hardwareBound: result.signerBinding.hardwareBound,
            digest,
          }),
          'nodes',
        );
        args.onFrame.push({ hardwareBound: result.signerBinding.hardwareBound, digest });
      }
      approvedAnywhere = true;
    } else {
      step.fail(
        `${node}: ${trust.organization} approves ${approved.length === 0 ? 'no digest' : approved.join(', ')} for ${hostname} on cloud build ${entry.cloudBuild}, and the evidence attests to ${digest}`,
        undefined,
        fit(
          `${args.names.ofNode(node)}: evidence ${digestHandle(digest)} is not a digest ${args.names.ofNode(trust.organization)} approves for it`,
        ),
      );
    }
  }

  if (approvedAnywhere || admitters.length === 0) {
    args.verified.set(node, {
      hostname,
      evidenceDigest: digest,
      cloud: matched?.cloud ?? '',
      rootFingerprint: result.matchedRoot.fingerprint,
      // `verifyHostname` has already compared this to the stored leaf; carrying it out is what lets
      // step 3 hold a peer's *observation* to the same fingerprint (ADR-006 step 3).
      tlsFingerprint: payload.certFingerprint,
    });
  }
}

/** Hands the verifier the bytes the bundle archived, and nothing else. */
function replay(expectedUrl: string, body: string): typeof fetch {
  return async (input) => {
    const requested = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (requested !== expectedUrl) {
      throw new Error(`the verifier asked for ${requested}, which this bundle does not archive`);
    }
    return new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
  };
}
