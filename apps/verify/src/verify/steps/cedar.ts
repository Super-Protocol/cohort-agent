import { join } from 'node:path';
import type { Entities } from '@cedar-policy/cedar-wasm/nodejs';
import {
  BoundaryEngine,
  buildStore,
  type EvaluationSide,
  loadPolicySet,
  MAPPING_VERSION,
  type PolicySet,
  verifyPolicySet,
} from '@cohort-agent/boundary';
import { hexDigest } from '@cohort-agent/peer-attestation';
import { type DisplayNames, fit, handle } from '../brief.js';
import { BUNDLE, type Bundle, isDirectory, messageOf } from '../bundle.js';
import type { StepRecorder } from '../report.js';
import { count, list, type Receipt, text } from '../spans.js';
import type { LoadedTrust } from '../trust.js';

export interface CedarCheckParams {
  bundle: Bundle;
  step: StepRecorder;
  /** One name per party on screen (SUP-1287). */
  names: DisplayNames;
  receipts: readonly Receipt[];
  trusts: readonly LoadedTrust[];
}

/**
 * What the frame calls an organization whose archived policy set is not here.
 *
 * Said the same way wherever it is found — by `policy.loaded`, and by every decision of that
 * organization the replay could not reach — so the default form prints the one sentence once
 * instead of printing it twelve times for one swapped directory (SUP-1289).
 */
function noArchivedSet(params: CedarCheckParams, organization: string): string {
  return fit(`${params.names.ofNode(organization)}: no archived policy set of it travels in the bundle`);
}

/**
 * Which evaluation this is, in a frame.
 *
 * `evaluation.id` is already prefixed with the organization that ran it — `clinic:requester:0` — so
 * the display name in front of it would say the party twice. What is left is the probe, which is
 * what tells one of a counter-proposal search's rounds from the next (ADR-003 item 4).
 */
function probeWords(params: CedarCheckParams, receipt: Receipt): string {
  const organization = receipt.node;
  const probe = text(receipt.attributes['evaluation.id']);
  const own =
    probe === undefined
      ? handle(receipt.spanId)
      : probe.startsWith(`${organization}:`)
        ? probe.slice(organization.length + 1)
        : probe;
  return `${params.names.ofNode(organization)} ${own}`;
}

/** The archived AuthZEN request, with the evaluations the node ran over it. */
interface ArchivedRequest {
  exchangeHash?: unknown;
  request?: unknown;
  counterProposal?: unknown;
}

/**
 * Step 5 — every `handshake.policy.evaluate` span is replayed with cedar-wasm.
 *
 * Replayed from the archived request and the archived entity set, against the policy set whose
 * **meaning hash** the span names — and the policy set is loaded through the same loader a node
 * refuses to start without, so the officer's signature, the file manifest and the meaning hash
 * are all re-checked before a single policy is evaluated (architecture 4.5).
 *
 * The meaning hash is what makes the replay worth running. It is taken over Cedar's own JSON form
 * of each policy together with the schema and the language version, so swapping a policy set for
 * one that permits more moves the hash and this step reports a set that does not answer to the
 * hash the receipt names — which is the "swapped policy set" failure the storyboard demonstrates.
 *
 * Both the entity set and the request have to be archived, and for a reason the design spells out:
 * Cedar is not fail-closed about a principal it has never heard of. An unknown principal evaluates
 * as an entity with no attributes, and these policies never dereference `principal.*`, so such a
 * request is *allowed* (measured in SUP-1240). A replay with the wrong entity set would therefore
 * agree with a decision for the wrong reason.
 */
export async function checkCedar(params: CedarCheckParams): Promise<void> {
  const { step } = params;
  const sets = await loadPolicySets(params);

  const evaluations = params.receipts.filter((receipt) => receipt.name === 'handshake.policy.evaluate');
  if (evaluations.length === 0) {
    step.missing('the bundle carries no handshake.policy.evaluate span, so there is no decision to replay');
    return;
  }

  let reproduced = 0;
  for (const receipt of evaluations) {
    if (await replay({ ...params, receipt, sets })) reproduced += 1;
  }
  if (reproduced > 0) {
    step.headline(
      `Cedar decisions replayed: ${reproduced} of ${evaluations.length} reproduced from the archived requests and entity sets`,
      undefined,
      `Cedar policies replayed, ${reproduced} of ${evaluations.length} decisions reproduced`,
    );
  }

  // A policy set the session loaded, as its own `policy.loaded` receipt names it.
  for (const loaded of params.receipts.filter((receipt) => receipt.name === 'policy.loaded')) {
    const hash = text(loaded.attributes['policy.hash']);
    const set = sets.get(loaded.node);
    if (set === undefined) {
      step.missing(
        `${loaded.node}: policy.loaded names ${String(hash)} and no policy set of it travels in the bundle`,
        undefined,
        noArchivedSet(params, loaded.node),
      );
      continue;
    }
    if (set.hash !== hash) {
      step.fail(
        `${loaded.node}: policy.loaded names ${String(hash)} and the archived set means ${set.hash}`,
        undefined,
        fit(`${params.names.ofNode(loaded.node)}: the archived policy set is not the one its receipts name`),
      );
      continue;
    }
    const signer = text(loaded.attributes['policy.signer_kid']);
    if (signer !== set.signerKid) {
      step.fail(
        `${loaded.node}: policy.loaded names signer ${String(signer)} and the archived set is signed by ${set.signerKid}`,
        undefined,
        fit(`${params.names.ofNode(loaded.node)}: the archived policy set is signed by another officer key`),
      );
      continue;
    }
    step.pass(
      `${loaded.node}: policy set ${set.manifest.version} (${set.hash}) signed by ${set.signerKid}, ${set.policies.length} policy(ies)`,
    );
  }
}

/** Every `policies/<org>/` in the bundle, loaded and checked against that organization's officer. */
async function loadPolicySets(params: CedarCheckParams): Promise<Map<string, PolicySet>> {
  const { bundle, step } = params;
  const sets = new Map<string, PolicySet>();

  for (const organization of bundle.policyOrganizations) {
    const directory = join(bundle.dir, BUNDLE.policySet(organization));
    if (!(await isDirectory(directory))) continue;

    const trust = params.trusts.find((candidate) => candidate.organization === organization);
    if (trust === undefined) {
      step.missing(
        `${organization}: a policy set travels in the bundle and no officer-signed trust section names the key that signed it`,
        undefined,
        fit(`${params.names.ofNode(organization)}: a policy set no officer-signed trust section anchors`),
      );
      continue;
    }

    try {
      const unverified = await loadPolicySet({ organization, directory });
      sets.set(
        organization,
        await verifyPolicySet(unverified, {
          kid: trust.officer.kid,
          // The pack's officer key, as `OrganizationPack` declares it: `jose`'s `JWK` has no index
          // signature, and the two are the same document.
          jwk: trust.officer.jwk as Record<string, unknown>,
        }),
      );
    } catch (cause) {
      step.fail(
        `${organization}: the archived policy set does not load: ${messageOf(cause)}`,
        undefined,
        fit(`${params.names.ofNode(organization)}: its archived policy set does not load — ${messageOf(cause)}`),
      );
    }
  }

  return sets;
}

async function replay(
  args: CedarCheckParams & { receipt: Receipt; sets: ReadonlyMap<string, PolicySet> },
): Promise<boolean> {
  const { step, receipt } = args;
  const organization = receipt.node;
  const where = `${organization} ${text(receipt.attributes['evaluation.id']) ?? receipt.spanId}`;
  const shown = probeWords(args, receipt);

  const exchangeHash = text(receipt.attributes['exchange.hash']);
  if (exchangeHash === undefined) {
    step.fail(
      `${where}: the evaluation names no exchange hash`,
      undefined,
      `${shown}: the evaluation names no exchange hash`,
    );
    return false;
  }
  const hex = hexDigest(exchangeHash);

  const set = args.sets.get(organization);
  if (set === undefined) {
    step.missing(
      `${where}: no archived policy set of ${organization}, so its decision cannot be replayed`,
      undefined,
      noArchivedSet(args, organization),
    );
    return false;
  }
  const policyHash = text(receipt.attributes['policy.hash']);
  if (policyHash !== set.hash) {
    step.fail(
      `${where}: the evaluation names policy set ${String(policyHash)} and the archived set means ${set.hash}`,
      undefined,
      fit(`${shown}: the archived policy set is not the one this decision names`),
    );
    return false;
  }

  const requestFile = BUNDLE.request(hex);
  const archived = args.bundle.json<ArchivedRequest>(requestFile);
  if (archived === undefined) {
    step.missing(
      `${where}: ${requestFile} is not in the bundle, so there is no request to replay`,
      undefined,
      fit(`${shown}: the archived request for this decision is not in the bundle`),
    );
    return false;
  }
  if (archived === null || archived.request === undefined) {
    step.fail(
      `${where}: ${requestFile} carries no canonical exchange request`,
      undefined,
      fit(`${shown}: the archived request carries no canonical exchange request`),
    );
    return false;
  }

  const entitiesFile = BUNDLE.entities(organization, hex);
  const entities = args.bundle.json<Entities>(entitiesFile);
  if (entities === undefined) {
    step.missing(
      `${where}: ${entitiesFile} is not in the bundle, so there are no facts to replay the decision with`,
      undefined,
      fit(`${shown}: the archived entity set for this decision is not in the bundle`),
    );
    return false;
  }
  if (entities === null || !Array.isArray(entities)) {
    step.fail(
      `${where}: ${entitiesFile} is not a Cedar entity array`,
      undefined,
      fit(`${shown}: the archived entity set is not a Cedar entity array`),
    );
    return false;
  }

  const mapping = count(receipt.attributes['cedar.mapping_version']);
  if (mapping !== undefined && mapping !== MAPPING_VERSION) {
    step.notProven(
      `${where}: the decision was reached under AuthZEN mapping version ${mapping} and this build carries ${MAPPING_VERSION}, so the replay is not the same mapping`,
      undefined,
      fit(`${shown}: recorded under AuthZEN mapping ${mapping}, this build carries ${MAPPING_VERSION}`),
    );
    return false;
  }

  let decision: Awaited<ReturnType<BoundaryEngine['evaluate']>>;
  try {
    const store = await buildStore(entities);
    if (store.hash !== text(receipt.attributes['entities.hash'])) {
      step.fail(
        `${where}: ${entitiesFile} hashes to ${store.hash} and the evaluation names ${String(receipt.attributes['entities.hash'])}`,
        undefined,
        fit(
          `${shown}: the archived entity set hashes to ${handle(store.hash)}, the receipt names ${handle(String(receipt.attributes['entities.hash']))}`,
        ),
      );
      return false;
    }
    decision = await new BoundaryEngine(set, store).evaluate({
      request: archived.request,
      side: (text(receipt.attributes.side) ?? 'responder') as EvaluationSide,
      round: count(receipt.attributes.round) ?? 0,
    });
  } catch (cause) {
    step.fail(
      `${where}: the replay did not reach a decision: ${messageOf(cause)}`,
      undefined,
      fit(`${shown}: the replay did not reach a decision — ${messageOf(cause)}`),
    );
    return false;
  }

  if (decision.exchangeHash !== exchangeHash) {
    step.fail(
      `${where}: ${requestFile} hashes to ${decision.exchangeHash} and the evaluation was recorded for ${exchangeHash}`,
      undefined,
      fit(
        `${shown}: the archived request hashes to ${handle(decision.exchangeHash)}, recorded for ${handle(exchangeHash)}`,
      ),
    );
    return false;
  }

  const recorded = text(receipt.attributes['cedar.decision']);
  const replayed = decision.decision === 'permit' ? 'allow' : 'deny';
  if (recorded !== replayed) {
    step.fail(
      `${where}: the receipt records ${String(recorded)} and the replay answers ${replayed}`,
      undefined,
      fit(`${shown}: the receipt records ${String(recorded)} and the replay answers ${replayed}`),
    );
    return false;
  }

  const recordedPolicies = [...list(receipt.attributes['cedar.diagnostics'])].sort();
  const replayedPolicies = [...decision.determiningPolicies].sort();
  if (recordedPolicies.join('|') !== replayedPolicies.join('|')) {
    step.fail(
      `${where}: the receipt names ${recordedPolicies.join(', ') || '<none>'} as determining and the replay names ${replayedPolicies.join(', ') || '<none>'}`,
      undefined,
      fit(`${shown}: the receipt and the replay name different determining policies`),
    );
    return false;
  }

  const engine = text(receipt.attributes['cedar.engine_version']);
  const suffix =
    engine === decision.engineVersion
      ? ''
      : ` (recorded on cedar ${String(engine)}, replayed on ${decision.engineVersion})`;
  const summaries = replayedPolicies
    .map((id) => set.policies.find((policy) => policy.id === id)?.summary)
    .filter((summary): summary is string => summary !== undefined);
  step.pass(
    `${where}: ${replayed} by ${replayedPolicies.join(', ') || 'no permitting policy'}${suffix}${summaries.length > 0 ? ` — ${summaries.join('; ')}` : ''}`,
  );
  return true;
}
