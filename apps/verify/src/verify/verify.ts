import type { TrustAnchor } from './anchor.js';
import { DisplayNames, fit } from './brief.js';
import { Bundle } from './bundle.js';
import { reportOf, type StepId, StepRecorder, type VerifyReport } from './report.js';
import { nodeFactsOf, type Receipt, receiptsOf, text } from './spans.js';
import { checkCedar } from './steps/cedar.js';
import { checkEvidence } from './steps/evidence.js';
import { checkIdentity } from './steps/identity.js';
import { checkManifest } from './steps/manifest.js';
import { checkMessages } from './steps/messages.js';
import { checkModel } from './steps/model.js';
import { checkOutcomes } from './steps/outcomes.js';
import { checkPassports } from './steps/passports.js';
import { checkPsi } from './steps/psi.js';
import { checkSignatures } from './steps/signatures.js';
import { type LoadedTrust, loadTrustSections } from './trust.js';

export interface VerifyOptions {
  /**
   * Reach Intel's collateral, Super Protocol's measurement registry and Microsoft Azure
   * Attestation for the pinned roots' embedded quotes. Off by default: the storyboard's last
   * scene runs after the deployments are gone, and the clauses that need those services are
   * printed as not proven rather than skipped in silence (SUP-1268).
   */
  collateral?: boolean;
}

export interface VerifyParams extends VerifyOptions {
  /**
   * The officer keys and pinned roots this bundle is held to, from outside it.
   *
   * Required, not optional: a bundle carries the key its own trust section is signed with, so
   * without an anchor the strongest thing `verify` could say is "this party agrees with itself".
   * The command resolves the repository's `policies/` by default and refuses to run without one.
   */
  anchor: TrustAnchor;
}

/** The ten steps of ADR-006 decision 6, with the line each one prints as its heading. */
const STEPS: ReadonlyArray<{ id: StepId; title: string }> = [
  { id: 'manifest', title: 'manifest covers every file' },
  { id: 'evidence', title: 'Deployment Evidence against the pinned roots' },
  { id: 'identity', title: 'identity documents, attested by observation' },
  { id: 'signatures', title: 'span signatures over {resource, scope, span}' },
  { id: 'cedar', title: 'Cedar decisions, replayed' },
  { id: 'passports', title: 'passport chains and their narrowing' },
  { id: 'messages', title: 'messages that crossed a boundary' },
  { id: 'psi', title: 'private set intersection' },
  { id: 'model', title: 'model endpoint' },
  { id: 'laboratories', title: 'handshake outcomes' },
];

/**
 * `cohort-agent verify <bundle-directory>` (ADR-006 decision 6).
 *
 * The ten steps run in the ADR's order because each one is the ground the next stands on: a
 * manifest that does not cover the directory makes every later read meaningless, a span signature
 * is worth nothing until the key that made it is bound to a deployment, and a Cedar decision is
 * worth nothing until the span naming it is signed. Every step prints its own lines and fails
 * closed, and a step that cannot run says so rather than passing.
 *
 * Nothing here reaches the network except the collateral clause of the root quotes, which is off
 * unless asked for. The bundle is read once, into memory, and everything else is pure computation
 * over those bytes — which is why this runs in about a second with collateral cached, as the
 * storyboard's last scene requires.
 */
export async function verifyBundle(bundleDir: string, params: VerifyParams): Promise<VerifyReport> {
  const startedMs = Date.now();
  const bundle = await Bundle.open(bundleDir);
  const collateral = params.collateral ?? false;
  const anchor = params.anchor;

  const recorders = new Map<StepId, StepRecorder>(
    STEPS.map((step, index) => [step.id, new StepRecorder(index + 1, step.id, step.title)]),
  );
  const recorder = (id: StepId): StepRecorder => recorders.get(id) as StepRecorder;

  const byNode = new Map<string, Receipt[]>();
  for (const node of bundle.spanNodes) {
    byNode.set(node, receiptsOf(bundle, node) ?? []);
  }
  const receipts = [...byNode.values()].flat();

  const window = sessionWindow(bundle, receipts);
  const hosts = hostsOf(bundle, byNode);

  const trusts: LoadedTrust[] = [];
  const broken: Array<{ organization: string; reason: string }> = [];
  for (const load of await loadTrustSections(bundle)) {
    if (load.ok) trusts.push(load.trust);
    // An absent section is reported against the participant list in `checkEvidence`, which knows
    // which organizations the bundle had to carry one for; here only a broken one is a finding.
    else if (!('absent' in load)) broken.push({ organization: load.organization, reason: load.reason });
  }

  // One name per party on screen, from the officer-signed packs rather than from this tool.
  //
  // Built before step 1 prints, because a party is called the same thing on every line of the
  // frame, step 1's included. Nothing here changes what step 1 checks — it reads the directory and
  // the manifest, and every later step still reads through the same in-memory `Bundle` — and its
  // findings are still the first ones printed.
  const displayNames = new DisplayNames(trusts, hosts);

  for (const section of broken) {
    recorder('evidence').fail(
      `trust section of ${section.organization}: ${section.reason}`,
      undefined,
      fit(`${displayNames.ofNode(section.organization)}: its trust section does not load — ${section.reason}`),
    );
  }

  // Step 1 first, and over the directory rather than over anything a later step parsed.
  checkManifest(bundle, recorder('manifest'), displayNames);
  windowFindings({ bundle, step: recorder('manifest'), window, hasSpans: receipts.length > 0 });

  const evidence = await checkEvidence({
    bundle,
    step: recorder('evidence'),
    names: displayNames,
    trusts,
    anchor,
    hosts,
    requiredNodes: admittedNodes(hosts, receipts),
    collateral,
    window,
  });

  const { documents } = await checkIdentity({
    bundle,
    step: recorder('identity'),
    names: displayNames,
    hosts,
    receipts,
    evidence,
  });

  await checkSignatures({
    bundle,
    step: recorder('signatures'),
    names: displayNames,
    byNode,
    documents,
    evidence,
    sessionId: bundle.manifest.sessionId,
  });

  await checkCedar({ bundle, step: recorder('cedar'), names: displayNames, receipts, trusts, documents, anchor });
  await checkPassports({ bundle, step: recorder('passports'), names: displayNames, receipts, documents, window });
  checkMessages({ bundle, step: recorder('messages'), names: displayNames, receipts });
  checkPsi({ bundle, step: recorder('psi'), names: displayNames, receipts });
  await checkModel({ bundle, step: recorder('model'), names: displayNames, receipts, trusts, evidence, window });
  checkOutcomes({ step: recorder('laboratories'), names: displayNames, receipts, trusts, hosts });

  return reportOf({
    bundleDir,
    sessionId: bundle.manifest.sessionId,
    participants: bundle.participants,
    startedAt: new Date(window.startedAt).toISOString(),
    endedAt: new Date(window.endedAt).toISOString(),
    spans: receipts.length,
    mode: collateral ? 'online' : 'offline',
    trustAnchor: anchor.directory,
    steps: STEPS.map((step) => recorder(step.id).result()),
    elapsedMs: Date.now() - startedMs,
  });
}

/**
 * The nodes whose archived evidence the session's own receipts make required.
 *
 * A node that took part in an admitted session: either some receipt records ADMITTED about its
 * hostname, or it recorded an ADMITTED outcome itself. A message only crosses on an admitted
 * session, so that covers every sender and every receiver of a stored one — and it leaves out, by
 * the rule rather than by name, a peer that was BLOCKED before there was anything to archive.
 */
function admittedNodes(hosts: ReadonlyMap<string, string>, receipts: readonly Receipt[]): Set<string> {
  const admitted = new Set<string>();
  const outcomes = receipts.filter(
    (receipt) => receipt.name === 'handshake.outcome' && text(receipt.attributes.outcome) === 'ADMITTED',
  );
  for (const [node, hostname] of hosts) {
    if (outcomes.some((outcome) => outcome.node === node || text(outcome.attributes['peer.hostname']) === hostname)) {
      admitted.add(node);
    }
  }
  return admitted;
}

/**
 * The hostname each node's part names.
 *
 * Taken from the node's own Resource attributes, which are inside its span signatures, and only
 * then from `identity.json`, which is not: `cohort.node.evidence_host` exists so that a receipt
 * names the binding of architecture 1.2 without a reader deriving it from the trust domain
 * (SUP-1244), and taking it from the signed side first is what makes it worth having.
 */
function hostsOf(bundle: Bundle, byNode: ReadonlyMap<string, readonly Receipt[]>): Map<string, string> {
  const hosts = new Map<string, string>();
  for (const [node, receipts] of byNode) {
    const first = receipts[0];
    const fromSpans = first === undefined ? undefined : nodeFactsOf(first).evidenceHost;
    if (fromSpans !== undefined && fromSpans.length > 0) {
      hosts.set(node, fromSpans);
      continue;
    }
    const document = bundle.json<{ hostname?: unknown }>(bundle.identityKeyOf(node));
    if (document && typeof document.hostname === 'string' && document.hostname.length > 0) {
      hosts.set(node, document.hostname);
    }
  }
  return hosts;
}

/**
 * The session window the evidence freshness and the passport clocks are judged against.
 *
 * Taken from the **span timestamps**, which are inside the signatures step 4 checks, and not from
 * the manifest, which nothing signs: a reader who could widen the window could make any `issuedAt`
 * fresh and any `exp` unexpired, and on an assembled bundle the manifest is written by this tool
 * itself. The manifest's declared window is a cross-check — it has to contain the spans — and
 * `windowFindings` is where that is reported.
 */
function sessionWindow(bundle: Bundle, receipts: readonly Receipt[]): { startedAt: number; endedAt: number } {
  let start: number | undefined;
  let end: number | undefined;
  for (const receipt of receipts) {
    const span = receipt.payload.span as { startTimeUnixNano?: unknown; endTimeUnixNano?: unknown };
    const from = millisecondsOf(span.startTimeUnixNano);
    const to = millisecondsOf(span.endTimeUnixNano);
    if (from !== undefined && (start === undefined || from < start)) start = from;
    if (to !== undefined && (end === undefined || to > end)) end = to;
  }
  if (start !== undefined || end !== undefined) {
    const from = start ?? (end as number);
    return { startedAt: from, endedAt: end ?? from };
  }

  // No span carries a readable timestamp. The manifest is then the only statement there is; step 1
  // has already said the bundle carries no checkable spans.
  const declaredStart = Date.parse(bundle.manifest.startedAt ?? '');
  const declaredEnd = Date.parse(bundle.manifest.endedAt ?? '');
  if (!Number.isNaN(declaredStart) && !Number.isNaN(declaredEnd) && declaredEnd >= declaredStart) {
    return { startedAt: declaredStart, endedAt: declaredEnd };
  }
  const fallback = Date.now();
  return { startedAt: fallback, endedAt: fallback };
}

/**
 * The manifest's declared window against the one the signed spans fix.
 *
 * A manifest that does not contain its own spans is describing a different session, or has been
 * edited to move the clock the evidence and the passports are judged by. Either way it is a
 * failure of the bundle rather than a thing to prefer one of.
 */
function windowFindings(args: {
  bundle: Bundle;
  step: StepRecorder;
  window: { startedAt: number; endedAt: number };
  hasSpans: boolean;
}): void {
  if (!args.hasSpans) return;
  const declaredStart = Date.parse(args.bundle.manifest.startedAt ?? '');
  const declaredEnd = Date.parse(args.bundle.manifest.endedAt ?? '');
  if (Number.isNaN(declaredStart) || Number.isNaN(declaredEnd)) {
    args.step.missing('the manifest declares no readable session window');
    return;
  }
  if (declaredStart > args.window.startedAt || declaredEnd < args.window.endedAt) {
    args.step.fail(
      `the manifest declares ${args.bundle.manifest.startedAt}..${args.bundle.manifest.endedAt}, which does not contain the signed spans ${new Date(args.window.startedAt).toISOString()}..${new Date(args.window.endedAt).toISOString()}`,
      undefined,
      'the session window the manifest declares does not contain the signed spans',
    );
    return;
  }
  args.step.pass(
    `session window ${new Date(args.window.startedAt).toISOString()}..${new Date(args.window.endedAt).toISOString()}, from the signed spans and within the manifest's`,
  );
}

/**
 * An OTLP nanosecond timestamp in milliseconds, or `undefined` for anything that is not one.
 *
 * `BigInt('not-a-number')` throws, and a bundle is a document a stranger hands you: a span with an
 * edited timestamp must come out as a finding of some step, not as a `SyntaxError` that takes the
 * whole run down before a single line has been printed.
 */
function millisecondsOf(value: unknown): number | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  try {
    return Number(BigInt(value) / 1_000_000n);
  } catch {
    return undefined;
  }
}
