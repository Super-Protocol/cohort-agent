import { encodeSignerBinding, hexDigest } from '@cohort-agent/peer-attestation';
import { X509Certificate } from '@peculiar/x509';
import { type DeploymentEvidencePayload, sha256Fingerprint, verifyHostname } from '@super-protocol/swarm-attestation';
import { type DisplayNames, digestHandle, fit } from '../brief.js';
import { BUNDLE, type Bundle, messageOf } from '../bundle.js';
import type { StepRecorder } from '../report.js';
import { type Receipt, text } from '../spans.js';
import type { LoadedTrust } from '../trust.js';
import type { EvidenceOutcome } from './evidence.js';

export interface ModelCheckParams {
  bundle: Bundle;
  step: StepRecorder;
  /** One name per party on screen (SUP-1287). */
  names: DisplayNames;
  receipts: readonly Receipt[];
  trusts: readonly LoadedTrust[];
  /** Step 2's outcome, for the one list of roots both steps are allowed to trust. */
  evidence: EvidenceOutcome;
  window: { startedAt: number; endedAt: number };
}

/**
 * Step 9 — the model endpoint behind every `agent.model.call`, and the waiver printed in full.
 *
 * The Confidential Router is the one endpoint whose hardware-bound signer requirement is waived:
 * it runs on frozen production whose evidence signer is not hardware-bound today. ADR-001 item 6
 * is explicit that the waiver is **printed, not hidden** — so this step always states what the
 * signer actually was, and a reader of the last scene sees "model endpoint signer: not
 * hardware-bound" rather than a line that passes in silence.
 *
 * What is not waived is the rest: the endpoint has to be the one the organization's own signed
 * pack declares, and the digest it attested to has to be one that pack approves for that cloud
 * build. A model dependency outside the pack is a model dependency nobody approved.
 */
export async function checkModel(params: ModelCheckParams): Promise<void> {
  const { step } = params;
  const calls = params.receipts.filter((receipt) => receipt.name === 'agent.model.call');
  if (calls.length === 0) {
    step.notProven('the bundle carries no agent.model.call span, so no model endpoint is named in it');
    return;
  }

  // One finding per endpoint and caller, not one per call: a run makes a call per note and the
  // facts under check are the same every time.
  const seen = new Set<string>();
  for (const call of calls) {
    const host = text(call.attributes['model.endpoint_host']) ?? '';
    const key = `${call.node}/${host}`;
    if (seen.has(key)) continue;
    seen.add(key);
    await checkEndpoint({
      ...params,
      call,
      host,
      calls: calls.filter((other) => other.node === call.node && text(other.attributes['model.endpoint_host']) === host)
        .length,
    });
  }

  for (const organization of [...new Set(calls.map((call) => call.node))]) {
    checkGuardrails({ ...params, organization, calls: calls.filter((call) => call.node === organization) });
  }
}

/**
 * The rails the calls of one organization were made under (ADR-010 §8.3).
 *
 * The one thing a reader of a published bundle needs here is the hash: "input and output rails ran
 * under configuration `<hash12>`" is a sentence about a conclusion, and the hash is what makes it
 * checkable against the rails configuration the officer signed. So this states the hash, how many
 * calls each outcome covers, and the one disagreement that would make the sentence false — the
 * spans naming a hash the bundle's archived settings do not.
 *
 * A bundle whose calls carry no rails at all is `not proven` and not a pass: the deployment may
 * have run none, which is a state its pack is allowed to be in, and a step that passed in silence
 * would let a node with no rails read exactly like a node with them (the honesty rule of SUP-1388).
 */
function checkGuardrails(args: ModelCheckParams & { organization: string; calls: readonly Receipt[] }): void {
  const { step, organization, calls } = args;
  const name = args.names.ofNode(organization);
  const hashes = new Set(calls.map((call) => text(call.attributes['guardrails.config_hash'])).filter(isText));

  if (hashes.size === 0) {
    step.notProven(
      `${organization}: its model calls name no rails configuration, so this bundle does not say whether any ran`,
      undefined,
      fit(`${name}: its model calls name no guardrails configuration`),
    );
    return;
  }
  if (hashes.size > 1) {
    step.fail(
      `${organization}: its model calls name ${hashes.size} different rails configurations (${[...hashes].join(', ')})`,
      undefined,
      fit(`${name}: its model calls name more than one guardrails configuration`),
    );
    return;
  }
  const hash = [...hashes][0] as string;

  // The archived configuration, when the bundle carries it: a span is signed, so a span that
  // disagrees with the archive is not a lie about the rails — it is an archive written from
  // somewhere else, and either way a reader should not be told which rails ran.
  const archivedText = args.bundle.text(BUNDLE.guardrails(organization));
  if (archivedText !== undefined) {
    let archived: { configHash?: unknown; version?: unknown; files?: unknown };
    try {
      archived = JSON.parse(archivedText) as typeof archived;
    } catch (cause) {
      step.fail(
        `${BUNDLE.guardrails(organization)} is not JSON: ${messageOf(cause)}`,
        undefined,
        fit(`${name}: its archived guardrails configuration is not JSON`),
      );
      return;
    }
    if (archived.configHash !== hash) {
      step.fail(
        `${organization}: its model calls were made under ${hash} and its archived rails configuration is ` +
          `${String(archived.configHash)}`,
        undefined,
        fit(`${name}: its receipts and its archived guardrails configuration name different rails`),
      );
      return;
    }
  }

  const counted = (outcome: string): number =>
    calls.filter((call) => text(call.attributes['guardrails.outcome']) === outcome).length;
  const blocked = counted('blocked');
  const altered = counted('altered');
  const version = text(calls[0]?.attributes['guardrails.version']) ?? 'an unrecorded version';
  step.pass(
    `${organization}: ${calls.length} model call(s) under NeMo Guardrails ${version}, rails configuration ${hash}` +
      `${archivedText === undefined ? ' (not archived in this bundle)' : ''}` +
      `${blocked === 0 ? '' : `, ${blocked} stopped by a rail`}${altered === 0 ? '' : `, ${altered} altered by a rail`}`,
  );
  if (blocked > 0) {
    // Said in its own line as well as counted above: a blocked call is a model step that reached no
    // conclusion, and a reader counting notes should know the cohort is short by that many rather
    // than infer it from `notesRefused` alone.
    step.headline(`${organization}: ${blocked} model call(s) were stopped by a rail and returned no completion`, {
      blocked,
    });
  }
}

function isText(value: string | undefined): value is string {
  return typeof value === 'string' && value.length > 0;
}

async function checkEndpoint(args: ModelCheckParams & { call: Receipt; host: string; calls: number }): Promise<void> {
  const { step, call, host } = args;
  const organization = call.node;
  const name = args.names.ofNode(organization);

  if (host.length === 0) {
    step.fail(
      `${organization}: an agent.model.call names no endpoint host`,
      undefined,
      fit(`${name}: one of its model calls names no endpoint host`),
    );
    return;
  }

  const binding = text(call.attributes['model.signer_binding']) ?? 'not recorded';
  const digest = hexDigest(text(call.attributes['model.evidence_digest']) ?? '');
  const model = text(call.attributes['model.name']) ?? '<unnamed>';

  const trust = args.trusts.find((candidate) => candidate.organization === organization);
  if (trust === undefined) {
    step.missing(
      `${organization}: no trust section in this bundle, so its model endpoint cannot be checked against a pack`,
      undefined,
      fit(`${name}: no trust section, so its model endpoint cannot be checked against a pack`),
    );
  } else if (trust.incomplete !== undefined) {
    /* The third place the rule of SUP-1452 reaches: an organization whose trust
       in force is not in the bundle decides nothing here either. The endpoint and
       the digests that *are* here are the officer pack's, and an applied
       generation carries a whole trust section — `set.imported` appends the
       newest section of another deployment's archive verbatim (ADR-010 §3.7), so
       the endpoint and the Router's approved digest are both things a generation
       can move. With that generation absent, every answer this block gives is
       about a document the node was not using: "its pack declares no model
       endpoint", "its pack declares a different one", "attested to a digest its
       pack does not approve" — three failures over a node that called exactly
       what its officer's archive told it to. Step 2 has named the missing part
       and that is the statement. */
  } else if (trust.modelEndpoint === null) {
    step.fail(
      `${organization}: its pack declares no model endpoint and its agent called ${host}`,
      undefined,
      fit(`${name}: its pack declares no model endpoint and its agent called ${host}`),
    );
    return;
  } else if (trust.modelEndpoint.hostname !== host) {
    step.fail(
      `${organization}: its pack declares model endpoint ${trust.modelEndpoint.hostname} and its agent called ${host}`,
      undefined,
      fit(`${name}: its agent called ${host}, which its pack does not declare as its model endpoint`),
    );
    return;
  } else {
    const approved = trust.store.approvedDigests(host, trust.modelEndpoint.cloudBuild);
    if (digest.length === 0) {
      step.fail(
        `${organization}: the call to ${host} records no readable evidence digest`,
        undefined,
        fit(`${name}: its call to ${host} records no readable evidence digest`),
      );
      return;
    }
    if (!approved.includes(digest)) {
      step.fail(
        `${organization}: ${host} attested to ${digest}, which its pack does not approve for cloud build ${trust.modelEndpoint.cloudBuild}`,
        undefined,
        fit(`${name}: ${host} attested to ${digestHandle(digest)}, which its pack does not approve`),
      );
      return;
    }
    step.pass(
      `${organization}: ${args.calls} call(s) to ${model} on ${host}, evidence ${digest} approved for cloud build ${trust.modelEndpoint.cloudBuild}`,
    );
  }

  // The waiver, spelled out whatever the rest of the step concluded (ADR-001 item 6). The endpoint's
  // own evidence is replayed first so that the waiver can say, on one line, both of the things this
  // run could not establish about the endpoint — a frame has no room for a line each, and ADR-008
  // asks for "not hardware-bound" in words where the receipt carries an enum.
  const waived = /not-hardware-bound|not recorded/.test(binding);
  const archived = await replayEndpointEvidence({ ...args, host, foldAbsence: waived });
  if (waived) {
    step.notProven(
      `model endpoint signer: ${binding} — the hardware-bound requirement is waived for the Confidential Router only`,
      { signerBinding: binding },
      `Model endpoint signer: ${signerWords(binding)}${archived ? '' : ', and no archived evidence to re-check'}`,
      MODEL_ENDPOINT_ABSENCE,
    );
  } else {
    step.headline(`model endpoint signer: ${binding}`, { signerBinding: binding });
  }
}

/**
 * The fold the waiver carries: whether the endpoint's own evidence was archived.
 *
 * Named from both sides, so the suite can check that the line doing the carrying reached the frame
 * (`Finding.fold`, SUP-1289). It is only ever folded where the waiver prints, which is the one
 * place that can say both of these things on one line.
 */
const MODEL_ENDPOINT_ABSENCE = 'model-endpoint-absence';

/** The enum a receipt records, in the words ADR-008 asks the transcript to use. */
function signerWords(binding: string): string {
  if (/not-hardware-bound/.test(binding)) return 'not hardware-bound';
  if (/not recorded/.test(binding)) return 'not recorded in the receipts';
  return binding;
}

/**
 * The endpoint's own archived evidence, when the bundle carries it.
 *
 * Answers whether it was there, so the waiver above can fold the absence into its own line rather
 * than spending a second one on it.
 */
async function replayEndpointEvidence(
  args: ModelCheckParams & { host: string; foldAbsence: boolean },
): Promise<boolean> {
  const { bundle, step, host } = args;
  const file = BUNDLE.evidenceBundle(host);
  const evidenceText = bundle.text(file);
  if (evidenceText === undefined) {
    step.notProven(
      `${file} is not in the bundle, so the model endpoint's evidence rests on the receipt that recorded it`,
      undefined,
      args.foldAbsence ? false : 'Model endpoint: no archived evidence, only the receipt that recorded it',
      MODEL_ENDPOINT_ABSENCE,
    );
    return false;
  }

  try {
    JSON.parse(evidenceText);
  } catch (cause) {
    step.fail(
      `${file} is not JSON: ${messageOf(cause)}`,
      undefined,
      'Model endpoint: its archived evidence is not JSON',
    );
    return true;
  }

  // The roots step 2 accepted, not every PEM under `trust/`: step 2 refuses a root no officer-signed
  // trust section pins and no anchor publishes, and a step that took the unfiltered directory would
  // quietly re-admit exactly those.
  const roots = args.evidence.roots;
  if (roots.length === 0) {
    step.notProven(
      `${file}: the bundle pins no root to check the model endpoint's evidence against`,
      undefined,
      'Model endpoint: no pinned root to check its archived evidence against',
    );
    return true;
  }

  const leafPem = bundle.text(BUNDLE.evidenceTlsLeaf(host));
  let observedTlsFingerprint: string | undefined;
  if (leafPem !== undefined) {
    try {
      observedTlsFingerprint = await sha256Fingerprint(new Uint8Array(new X509Certificate(leafPem).rawData));
    } catch (cause) {
      step.fail(
        `${BUNDLE.evidenceTlsLeaf(host)} does not parse: ${messageOf(cause)}`,
        undefined,
        'Model endpoint: its archived TLS leaf does not parse',
      );
      return true;
    }
  }

  let result: Awaited<ReturnType<typeof verifyHostname>>;
  try {
    result = await verifyHostname({
      hostname: host,
      ...(observedTlsFingerprint === undefined ? {} : { observedTlsFingerprint }),
      trustedRoots: [...roots],
      // Waived here and nowhere else; the observed binding is printed above.
      requireHardwareBoundSigner: false,
      fetcher: async () => new Response(evidenceText, { status: 200, headers: { 'content-type': 'application/json' } }),
      now: new Date(args.window.endedAt),
    });
  } catch (cause) {
    // A finding, like the same call in step 2: a bundle that makes the platform verifier throw
    // must not cost the reader the nine steps that already ran.
    step.fail(
      `${file}: the platform verifier threw: ${messageOf(cause)}`,
      undefined,
      fit(`Model endpoint: the platform verifier threw — ${messageOf(cause)}`),
    );
    return true;
  }
  if (!result.ok) {
    step.fail(
      `${file}: the model endpoint's evidence does not verify (${result.stage}): ${result.reason}`,
      undefined,
      fit(`Model endpoint: its archived evidence does not verify (${result.stage}) — ${result.reason}`),
    );
    return true;
  }
  const payload = result.payload as DeploymentEvidencePayload;
  step.pass(
    `${host}: archived evidence ${hexDigest(payload.evidenceDigest)} verifies against ${result.matchedRoot.name}, signer ${encodeSignerBinding(result.signerBinding)}`,
  );
  return true;
}
