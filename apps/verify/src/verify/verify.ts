import { Bundle } from './bundle.js';
import { reportOf, type StepId, StepRecorder, type VerifyReport } from './report.js';
import { nodeFactsOf, type Receipt, receiptsOf } from './spans.js';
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
export async function verifyBundle(bundleDir: string, options: VerifyOptions = {}): Promise<VerifyReport> {
  const startedMs = Date.now();
  const bundle = await Bundle.open(bundleDir);
  const collateral = options.collateral ?? false;

  const recorders = new Map<StepId, StepRecorder>(
    STEPS.map((step, index) => [step.id, new StepRecorder(index + 1, step.id, step.title)]),
  );
  const recorder = (id: StepId): StepRecorder => recorders.get(id) as StepRecorder;

  // Step 1 first, and over the directory rather than over anything a later step parsed.
  checkManifest(bundle, recorder('manifest'));

  const byNode = new Map<string, Receipt[]>();
  for (const node of bundle.spanNodes) {
    byNode.set(node, receiptsOf(bundle, node) ?? []);
  }
  const receipts = [...byNode.values()].flat();

  const window = sessionWindow(bundle, receipts);
  const hosts = hostsOf(bundle, byNode);

  const trusts: LoadedTrust[] = [];
  for (const load of await loadTrustSections(bundle)) {
    if (load.ok) {
      trusts.push(load.trust);
      recorder('evidence').pass(
        `trust section of ${load.trust.organization} signed by officer ${load.trust.officer.kid}: ${load.trust.roots.length} root(s), ${load.trust.approvedDigests.length} approved digest(s)`,
      );
    } else if ('absent' in load) {
      recorder('evidence').absent(load.reason);
    } else {
      recorder('evidence').fail(`trust section of ${load.organization}: ${load.reason}`);
    }
  }

  const evidence = await checkEvidence({
    bundle,
    step: recorder('evidence'),
    trusts,
    hosts,
    collateral,
    window,
  });

  const { documents } = await checkIdentity({
    bundle,
    step: recorder('identity'),
    hosts,
    receipts,
    evidence,
  });

  await checkSignatures({
    bundle,
    step: recorder('signatures'),
    byNode,
    documents,
    sessionId: bundle.manifest.sessionId,
  });

  await checkCedar({ bundle, step: recorder('cedar'), receipts, trusts });
  await checkPassports({ bundle, step: recorder('passports'), receipts, documents, window });
  checkMessages({ bundle, step: recorder('messages'), receipts });
  checkPsi({ bundle, step: recorder('psi'), receipts });
  await checkModel({ bundle, step: recorder('model'), receipts, trusts, window });
  checkOutcomes({ step: recorder('laboratories'), receipts, trusts, hosts });

  return reportOf({
    bundleDir,
    sessionId: bundle.manifest.sessionId,
    participants: bundle.participants,
    startedAt: new Date(window.startedAt).toISOString(),
    endedAt: new Date(window.endedAt).toISOString(),
    mode: collateral ? 'online' : 'offline',
    steps: STEPS.map((step) => recorder(step.id).result()),
    elapsedMs: Date.now() - startedMs,
  });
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
    const document = bundle.json<{ hostname?: unknown }>(`identity/${node}.json`);
    if (document && typeof document.hostname === 'string' && document.hostname.length > 0) {
      hosts.set(node, document.hostname);
    }
  }
  return hosts;
}

/**
 * The session window the evidence freshness is judged against.
 *
 * The manifest's own `startedAt`/`endedAt` when they parse — that is the recording host's
 * statement about the session it merged — and the span timestamps otherwise, so a bundle whose
 * manifest carries no window is still checked against something the spans themselves fix rather
 * than against the moment the reader happens to run this.
 */
function sessionWindow(bundle: Bundle, receipts: readonly Receipt[]): { startedAt: number; endedAt: number } {
  const declaredStart = Date.parse(bundle.manifest.startedAt ?? '');
  const declaredEnd = Date.parse(bundle.manifest.endedAt ?? '');
  if (!Number.isNaN(declaredStart) && !Number.isNaN(declaredEnd) && declaredEnd >= declaredStart) {
    return { startedAt: declaredStart, endedAt: declaredEnd };
  }

  let start: number | undefined;
  let end: number | undefined;
  for (const receipt of receipts) {
    const span = receipt.payload.span as { startTimeUnixNano?: unknown; endTimeUnixNano?: unknown };
    const from = millisecondsOf(span.startTimeUnixNano);
    const to = millisecondsOf(span.endTimeUnixNano);
    if (from !== undefined && (start === undefined || from < start)) start = from;
    if (to !== undefined && (end === undefined || to > end)) end = to;
  }
  const fallback = Date.now();
  return { startedAt: start ?? fallback, endedAt: end ?? start ?? fallback };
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
