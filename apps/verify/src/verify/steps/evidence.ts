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
import { BUNDLE, type Bundle, messageOf } from '../bundle.js';
import type { StepRecorder } from '../report.js';
import { admittedBy, type LoadedTrust, peerEntry } from '../trust.js';

/** How far outside the session window a bundle's `issuedAt` may fall. Producers re-sign every 60 s. */
const SESSION_WINDOW_SLACK_MS = 5 * 60_000;

export interface EvidenceCheckParams {
  bundle: Bundle;
  step: StepRecorder;
  trusts: readonly LoadedTrust[];
  /** The nodes to check, and the hostname each one's part names. */
  hosts: ReadonlyMap<string, string>;
  /** `false` keeps the TCB, revocation, registry and MAA clauses unevaluated (ADR-006, SUP-1268). */
  collateral: boolean;
  window: { startedAt: number; endedAt: number };
}

export interface EvidenceOutcome {
  /** Nodes whose evidence verified, by node name, with what it attests to. */
  verified: Map<string, { hostname: string; evidenceDigest: string; cloud: string; rootFingerprint: string }>;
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
  const { step, trusts } = params;
  const verified: EvidenceOutcome['verified'] = new Map();

  const roots = await pinnedRoots(params);
  if (roots.length === 0) {
    step.absent('the bundle pins no cloud root, so no evidence bundle can be checked against one');
  }

  for (const [node, hostname] of params.hosts) {
    await checkNode({ ...params, node, hostname, roots, verified });
  }

  if (params.hosts.size === 0) {
    step.absent('the bundle names no node whose evidence could be checked');
  }

  // `trusts` is loaded by the caller so steps 5 and 9 share it; the findings about it belong here,
  // because an unsigned pack is a statement about what the evidence was checked against.
  if (trusts.length === 0) {
    step.absent('no organization trust section travels in this bundle, so nothing names an approved digest');
  }

  return { verified };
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
async function pinnedRoots(params: EvidenceCheckParams): Promise<PinnedRootPem[]> {
  const { bundle, step, trusts } = params;
  const roots: PinnedRootPem[] = [];

  for (const rootName of bundle.rootNames) {
    const pem = bundle.text(BUNDLE.root(rootName));
    if (pem === undefined) continue;

    let fingerprint: string;
    try {
      fingerprint = await sha256Fingerprint(new Uint8Array(new X509Certificate(pem).rawData));
    } catch (cause) {
      step.fail(`${BUNDLE.root(rootName)} does not parse as a certificate: ${messageOf(cause)}`);
      continue;
    }

    // Which cloud this root is for is the signed pack's answer, not the file name's.
    const pinnedBy = trusts.filter((trust) => trust.roots.some((root) => root.fingerprint === fingerprint));
    const cloud = pinnedBy.flatMap((trust) => trust.roots).find((root) => root.fingerprint === fingerprint)?.cloud;
    if (pinnedBy.length === 0 || cloud === undefined) {
      step.fail(
        `${BUNDLE.root(rootName)} (${fingerprint}) is pinned by no officer-signed trust section in this bundle`,
      );
      continue;
    }

    roots.push({ cloud, name: rootName, pem, fingerprint });
    step.pass(`root for ${cloud} ${fingerprint} pinned by ${pinnedBy.map((trust) => trust.organization).join(', ')}`);
    await checkRootQuote({ ...params, rootName, cloud, pem, pinnedBy });
  }

  return roots;
}

/** The root's embedded TEE quote, re-checked as far as this run can, against the pin-time verdict. */
async function checkRootQuote(args: {
  bundle: Bundle;
  step: StepRecorder;
  collateral: boolean;
  rootName: string;
  cloud: string;
  pem: string;
  pinnedBy: readonly LoadedTrust[];
}): Promise<void> {
  const { bundle, step, pem } = args;
  // The file's own name, not the cloud's: a cloud may have several roots during a rotation, and
  // four lines all saying "root quote for recording-cloud-2" would not tell them apart.
  const cloud = args.rootName;
  const quoteFile = BUNDLE.rootQuote(args.rootName);
  const recorded = bundle.json<Record<string, unknown>>(quoteFile);
  if (recorded === undefined) {
    step.absent(`${quoteFile} is not in the bundle, so the pin-time quote verdict is not here to compare with`);
  } else if (recorded === null) {
    step.fail(`${quoteFile} is not JSON`);
  }

  const verdict = await verifyRootCertificate(pem, { collateral: args.collateral });
  if (!verdict.ok) {
    // A root with no embedded quote cannot be re-checked here at all. That is a limit of the
    // bundle rather than a refuted claim, and the officer-signed pin-time verdict beside it is
    // still what admitted the root — so it is printed as not proven, with the reason.
    if (/no TEE evidence/.test(verdict.error)) {
      step.absent(`root quote for ${cloud}: not re-checked — ${verdict.error}`);
    } else {
      step.fail(`root quote for ${cloud}: ${verdict.error}`);
    }
    return;
  }

  const evaluated = Object.entries(verdict.checks).filter(([, value]) => value !== 'not-evaluated');
  const broken = evaluated.filter(([, value]) => value !== true).map(([clause]) => clause);
  if (broken.length > 0) {
    step.fail(`root quote for ${cloud} (${verdict.kind}): ${broken.join(', ')} did not hold`);
    return;
  }
  step.pass(`root quote for ${cloud} (${verdict.kind}): ${evaluated.map(([clause]) => clause).join(', ')} re-verified`);

  const unevaluated = Object.entries(verdict.checks)
    .filter(([, value]) => value === 'not-evaluated')
    .map(([clause]) => clause);
  if (unevaluated.length > 0) {
    step.absent(
      `root quote for ${cloud}: ${unevaluated.join(', ')} need Intel's collateral, the measurement registry and MAA (SUP-1268)`,
      { pinTimeVerdict: recorded ?? null },
    );
  }
}

async function checkNode(
  args: EvidenceCheckParams & {
    node: string;
    hostname: string;
    roots: readonly PinnedRootPem[];
    verified: EvidenceOutcome['verified'];
  },
): Promise<void> {
  const { bundle, step, node, hostname, roots } = args;

  const bundleFile = BUNDLE.evidenceBundle(node);
  const evidenceText = bundle.text(bundleFile);
  if (evidenceText === undefined) {
    step.absent(`${node}: ${bundleFile} is not in the bundle, so its Deployment Evidence cannot be re-checked`);
    return;
  }

  try {
    JSON.parse(evidenceText);
  } catch (cause) {
    step.fail(`${node}: ${bundleFile} is not JSON: ${messageOf(cause)}`);
    return;
  }

  const leafPem = bundle.text(BUNDLE.evidenceTlsLeaf(node));
  let observedTlsFingerprint: string | undefined;
  if (leafPem === undefined) {
    step.absent(
      `${node}: ${BUNDLE.evidenceTlsLeaf(node)} is not in the bundle, so the binding to an observed TLS leaf rests on what the producer asserted`,
    );
  } else {
    try {
      observedTlsFingerprint = await sha256Fingerprint(new Uint8Array(new X509Certificate(leafPem).rawData));
    } catch (cause) {
      step.fail(`${node}: ${BUNDLE.evidenceTlsLeaf(node)} does not parse: ${messageOf(cause)}`);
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
    step.fail(`${node}: the platform verifier threw: ${messageOf(cause)}`);
    return;
  }

  if (!result.ok) {
    step.fail(`${node}: evidence does not verify (${result.stage}): ${result.reason}`);
    return;
  }
  if (result.kind !== 'DeploymentEvidence') {
    step.fail(`${node}: ${hostname} publishes ${result.kind}, not deployment evidence`);
    return;
  }

  const payload = result.payload as DeploymentEvidencePayload;
  const issuedAt = Date.parse(payload.issuedAt);
  if (Number.isNaN(issuedAt)) {
    step.fail(`${node}: the evidence carries no readable issuedAt`);
  } else if (
    issuedAt < args.window.startedAt - SESSION_WINDOW_SLACK_MS ||
    issuedAt > args.window.endedAt + SESSION_WINDOW_SLACK_MS
  ) {
    step.fail(
      `${node}: the evidence was issued at ${payload.issuedAt}, outside the session window ${new Date(args.window.startedAt).toISOString()}..${new Date(args.window.endedAt).toISOString()}`,
    );
  }

  if (!result.signerBinding.hardwareBound) {
    step.fail(
      `${node}: evidence signer is ${encodeSignerBinding(result.signerBinding)}, not bound to measured hardware`,
    );
  }

  const matched = roots.find((root) => root.fingerprint === result.matchedRoot.fingerprint);
  const digest = hexDigest(payload.evidenceDigest);
  if (digest === '') {
    step.fail(`${node}: evidence digest ${String(payload.evidenceDigest)} is neither hex nor sha256/<base64url>`);
    return;
  }

  const admitters = admittedBy(args.trusts, hostname);
  if (admitters.length === 0) {
    step.absent(`${node}: no trust section in this bundle lists ${hostname} as an approved peer`);
  }
  let approvedAnywhere = false;
  for (const trust of admitters) {
    const entry = peerEntry(trust, hostname);
    if (entry === undefined) continue;
    if (matched !== undefined && entry.cloud !== matched.cloud) {
      step.fail(
        `${node}: ${trust.organization} approves ${hostname} on cloud ${entry.cloud} and the evidence chains to the root of ${matched.cloud}`,
      );
      continue;
    }
    const approved = trust.store.approvedDigests(hostname, entry.cloudBuild);
    if (approved.includes(digest)) {
      const line = `${node} (${hostname}): evidence ${digest} approved by ${trust.organization} for cloud build ${entry.cloudBuild}, signer ${encodeSignerBinding(result.signerBinding)}`;
      // One line per node in the short form, and one per approving organization in the long one.
      // Every organization that admitted this node is its own statement and all of them are
      // checked; the closing scene is about the node, and four ways of saying so would bury the
      // rest of the transcript.
      if (approvedAnywhere) step.pass(line);
      else step.headline(line);
      approvedAnywhere = true;
    } else {
      step.fail(
        `${node}: ${trust.organization} approves ${approved.length === 0 ? 'no digest' : approved.join(', ')} for ${hostname} on cloud build ${entry.cloudBuild}, and the evidence attests to ${digest}`,
      );
    }
  }

  if (approvedAnywhere || admitters.length === 0) {
    args.verified.set(node, {
      hostname,
      evidenceDigest: digest,
      cloud: matched?.cloud ?? '',
      rootFingerprint: result.matchedRoot.fingerprint,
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
