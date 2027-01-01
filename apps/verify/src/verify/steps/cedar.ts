import { join } from 'node:path';
import type { Entities } from '@cedar-policy/cedar-wasm/nodejs';
import {
  AGENT_TYPE,
  type ApprovedDeployment,
  BoundaryEngine,
  buildStore,
  derivedAgents,
  type EntityStore,
  type EvaluationSide,
  entityKey,
  loadPolicySet,
  MAPPING_VERSION,
  POLICY_SET_FILE,
  type PolicySet,
  verifyPolicySet,
} from '@cohort-agent/boundary';
import { hexDigest, type IdentityDocument } from '@cohort-agent/peer-attestation';
import { jcs } from '@cohort-agent/receipts';
import type { AppliedRecord, SignedRecord } from '@cohort-agent/schemas';
import { compactVerify, importJWK, type JWK } from 'jose';
import type { TrustAnchor } from '../anchor.js';
import { type DisplayNames, fit, handle } from '../brief.js';
import { BUNDLE, type Bundle, isDirectory, messageOf } from '../bundle.js';
import type { StepRecorder } from '../report.js';
import { count, list, type Receipt, text } from '../spans.js';
import type { LoadedTrust } from '../trust.js';
import { reportIdentityProvider } from './identity-provider.js';

export interface CedarCheckParams {
  bundle: Bundle;
  step: StepRecorder;
  /** One name per party on screen (SUP-1287). */
  names: DisplayNames;
  receipts: readonly Receipt[];
  trusts: readonly LoadedTrust[];
  /**
   * The verified identity document of each node, from step 3.
   *
   * Step 5a resolves the signer of an applied policy set by `kid` across the
   * signing key a node publishes and the keys it has retired, and those are in
   * `identity.json` — a document step 3 checked and a peer observed being served
   * by the attested deployment (ADR-010 §2.5).
   */
  documents: ReadonlyMap<string, IdentityDocument>;
  /** The officer keys published outside the bundle, which anchor every chain. */
  anchor: TrustAnchor;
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
  // One such receipt per generation: a node that started on the pack's set and
  // then applied a change wrote two, and both have to find their own set.
  for (const loaded of params.receipts.filter((receipt) => receipt.name === 'policy.loaded')) {
    const hash = text(loaded.attributes['policy.hash']);
    const archived = sets.get(loaded.node) ?? [];
    if (archived.length === 0) {
      step.missing(
        `${loaded.node}: policy.loaded names ${String(hash)} and no policy set of it travels in the bundle`,
        undefined,
        noArchivedSet(params, loaded.node),
      );
      continue;
    }
    const signer = text(loaded.attributes['policy.signer_kid']);
    const sameHash = archived.filter((candidate) => candidate.hash === hash);
    if (sameHash.length === 0) {
      step.fail(
        `${loaded.node}: policy.loaded names ${String(hash)} and the archived set(s) mean ${archived.map((candidate) => candidate.hash).join(', ')}`,
        undefined,
        fit(`${params.names.ofNode(loaded.node)}: the archived policy set is not the one its receipts name`),
      );
      continue;
    }
    /* By the hash **and** the signer, because a rollback produces two archived
       sets with one meaning hash: generation 0 as the officer signed it, and the
       generation that rolled back to it as the node signed it (ADR-010 §3.6).
       Picking by the hash alone matched the officer's copy against a
       `policy.loaded` that names the signing key, and read a correct bundle as a
       set signed by another key. */
    const set = sameHash.find((candidate) => candidate.signerKid === signer);
    if (set === undefined) {
      step.fail(
        `${loaded.node}: policy.loaded names signer ${String(signer)} and the archived set(s) of that meaning are signed by ${sameHash.map((candidate) => candidate.signerKid).join(', ')}`,
        undefined,
        fit(`${params.names.ofNode(loaded.node)}: the archived policy set is signed by another key`),
      );
      continue;
    }
    step.pass(
      `${loaded.node}: policy set ${set.manifest.version} (${set.hash}) signed by ${set.signerKid}, ${set.policies.length} policy(ies)`,
    );
  }
}

/**
 * Every `policies/<org>/` in the bundle, loaded and checked against the key that
 * signed it.
 *
 * Two keys can have: the pack's officer key, which is the origin set and reads as
 * it always has; or an organization signing key that `identity/<org>.json` lists,
 * which is a set the node compiled and signed on an officer's authorized request
 * (ADR-010 §2.5 step 5a). The second is only worth anything with an unbroken
 * chain of applied records behind it, which {@link checkProvenance} is.
 */
async function loadPolicySets(params: CedarCheckParams): Promise<Map<string, PolicySet[]>> {
  const { bundle, step } = params;
  const sets = new Map<string, PolicySet[]>();

  for (const organization of bundle.policyOrganizations) {
    const trust = params.trusts.find((candidate) => candidate.organization === organization);
    if (trust === undefined) {
      step.missing(
        `${organization}: a policy set travels in the bundle and no officer-signed trust section names the key that signed it`,
        undefined,
        fit(`${params.names.ofNode(organization)}: a policy set no officer-signed trust section anchors`),
      );
      continue;
    }

    const loaded: PolicySet[] = [];
    for (const generation of bundle.policyGenerationsOf(organization)) {
      const directory = join(bundle.dir, BUNDLE.policyGeneration(organization, generation));
      if (!(await isDirectory(directory))) continue;
      const where = generation === 0 ? organization : `${organization} generation ${generation}`;

      let unverified: Awaited<ReturnType<typeof loadPolicySet>>;
      try {
        unverified = await loadPolicySet({ organization, directory });
      } catch (cause) {
        step.fail(
          `${where}: the archived policy set does not load: ${messageOf(cause)}`,
          undefined,
          fit(`${params.names.ofNode(organization)}: its archived policy set does not load — ${messageOf(cause)}`),
        );
        continue;
      }

      const officer = { kid: trust.officer.kid, jwk: trust.officer.jwk as Record<string, unknown> };
      try {
        loaded.push(await verifyPolicySet(unverified, officer));
      } catch (officerRefusal) {
        // Not an origin set, then. It has to be a set this deployment signed
        // itself, with a key its own identity document publishes — and it has to
        // have a chain of applied records behind it (step 5a).
        const signed = await verifyWithSigningKey({ params, organization, unverified });
        if (signed === undefined) {
          step.fail(
            `${where}: the archived policy set verifies with neither the officer key ${trust.officer.kid} nor any signing key identity.json lists: ${messageOf(officerRefusal)}`,
            undefined,
            fit(`${params.names.ofNode(organization)}: its archived policy set is signed by a key nothing anchors`),
          );
          continue;
        }
        if (await checkProvenance({ params, organization, set: signed, trust, generation })) loaded.push(signed);
      }
    }

    if (loaded.length > 0) sets.set(organization, loaded);
  }

  return sets;
}

/** The set as verified by a signing key `identity/<org>.json` publishes, or `undefined`. */
async function verifyWithSigningKey(args: {
  params: CedarCheckParams;
  organization: string;
  unverified: Awaited<ReturnType<typeof loadPolicySet>>;
}): Promise<PolicySet | undefined> {
  const document = args.params.documents.get(args.organization);
  if (document === undefined) return undefined;
  for (const key of signingKeysOf(document)) {
    try {
      return await verifyPolicySet(args.unverified, { kid: key.kid, jwk: key.jwk as Record<string, unknown> });
    } catch {
      // The next key. A document lists one current signing key and the keys it
      // retired, and a set signed years ago verifies with a retired one.
    }
  }
  return undefined;
}

function signingKeysOf(document: IdentityDocument): { kid: string; jwk: JWK }[] {
  return [
    ...(document.keys.signing === undefined ? [] : [document.keys.signing]),
    ...(document.keys.retiredSigning ?? []),
  ].map((entry) => ({ kid: entry.kid, jwk: entry.jwk as JWK }));
}

/**
 * Step 5a — the provenance chain from the officer-signed origin to this set
 * (ADR-010 §2.5).
 *
 * ADR-003 rejected "signature by the node's key instead of a human key" because
 * then the policy would be just configuration the deployer chose. What makes an
 * applied set different is *this file*: an unbroken chain of records, each signed
 * by a key the deployment published and each naming the role, the opaque subject
 * hash and the issuer that authorized it, running back to a set the officer
 * themselves signed. A set signed by a signing key with no chain behind it is not
 * a set this node ever ran, and the whole of step 5a is saying so.
 *
 * Returns whether the chain holds, because a set it does not hold for must not go
 * on to be replayed against: a replay that agreed with a receipt would read as a
 * reproduced decision.
 */
async function checkProvenance(args: {
  params: CedarCheckParams;
  organization: string;
  set: PolicySet;
  trust: LoadedTrust;
  /** The generation this archived directory is, from the name it is filed under. */
  generation: number;
}): Promise<boolean> {
  const { params, organization, set } = args;
  const { step } = params;
  const name = params.names.ofNode(organization);
  const key = BUNDLE.provenance(organization);

  const document = params.documents.get(organization);
  const raw = params.bundle.json<{ records?: SignedRecord[] }>(key);
  if (raw === undefined) {
    step.fail(
      `${organization}: the archived policy set is signed by ${set.signerKid}, a signing key rather than an officer key, and ${key} is not in the bundle — a set signed by the signing key with no chain behind it is not a set this node ever ran`,
      undefined,
      fit(`${name}: a node-signed policy set with no chain of applied changes behind it`),
    );
    return false;
  }
  if (raw === null || !Array.isArray(raw.records) || raw.records.length === 0) {
    step.fail(
      `${organization}: ${key} carries no chain of applied records`,
      undefined,
      fit(`${name}: its chain of applied changes is unreadable`),
    );
    return false;
  }

  const records = raw.records;
  const origin = records[0] as SignedRecord;
  const anchored = params.anchor.organizations.get(organization);
  if (anchored === undefined) {
    step.fail(
      `${params.anchor.directory} publishes no organization "${organization}", so the origin of its chain is anchored by nothing`,
      undefined,
      fit(`${name}: nothing published outside the bundle anchors the origin of its chain`),
    );
    return false;
  }
  if (origin.record.generation !== 0 || origin.record.signerKid !== anchored.officer.kid) {
    step.fail(
      `${organization}: the chain starts at generation ${origin.record.generation} signed by ${origin.record.signerKid}, and ${params.anchor.directory} publishes officer ${anchored.officer.kid}`,
      undefined,
      fit(`${name}: the origin of its chain is a set its published officer did not sign`),
    );
    return false;
  }

  let previousHash: string | undefined;
  for (const [index, signed] of records.entries()) {
    const { record } = signed;
    if (record.generation !== index) {
      step.fail(
        `${organization}: ${key} holds generation ${record.generation} where generation ${index} should be`,
        undefined,
        fit(`${name}: its chain of applied changes has a hole in it`),
      );
      return false;
    }
    if (record.previousHash !== previousHash) {
      step.fail(
        `${organization}: generation ${record.generation} follows ${String(record.previousHash)} and generation ${index - 1} means ${String(previousHash)}`,
        undefined,
        fit(`${name}: its chain of applied changes is broken at generation ${record.generation}`),
      );
      return false;
    }
    if (document === undefined || !(await recordVerifies(signed, document))) {
      step.fail(
        `${organization}: the record of generation ${record.generation} does not verify with any signing key identity.json lists`,
        undefined,
        fit(`${name}: a record of its chain is signed by a key its document does not publish`),
      );
      return false;
    }
    if (record.generation > 0 && !actorPresent(record)) {
      step.fail(
        `${organization}: the record of generation ${record.generation} names no actor, so nothing says who authorized it`,
        undefined,
        fit(`${name}: an applied change its chain does not say who authorized`),
      );
      return false;
    }
    previousHash = record.policyHash;
  }

  // **Contains**, not ends at. A session that saw two applies carries three
  // generations, and this runs once per archived set: requiring the chain to end
  // at the set being checked would fail every generation but the newest, and the
  // decisions taken under those are exactly the ones the bundle carries them for.
  /* By the **generation the directory is filed under**, not by the meaning hash.
     A rollback is a new generation whose hash equals an older one (ADR-010 §3.6),
     so a chain can carry one hash two or three times; matching on the hash reports
     whichever of them the search happened to reach and names that change's officer
     and issuer for a different change. The generation is in the directory name,
     which `loadPolicySets` already has, so there is nothing to search for. */
  const link = records.find((signed) => signed.record.generation === args.generation);
  if (link === undefined) {
    step.fail(
      `${organization}: ${key} carries generations ${records.map((signed) => signed.record.generation).join(', ')} and the bundle archives generation ${args.generation}`,
      undefined,
      fit(`${name}: a generation in the bundle that its chain of applied changes does not carry`),
    );
    return false;
  }
  if (link.record.policyHash !== set.hash || link.record.signerKid !== set.signerKid) {
    step.fail(
      `${organization}: generation ${args.generation} is recorded as ${link.record.policyHash} signed by ${link.record.signerKid} and the archived directory means ${set.hash} signed by ${set.signerKid}`,
      undefined,
      fit(`${name}: a generation in the bundle is not the one its chain records`),
    );
    return false;
  }

  const newest = link.record;
  const digest = document === undefined ? 'an unarchived deployment' : hexDigest(document.evidenceDigest).slice(0, 12);
  if (newest.actor === undefined) {
    /* A generation nobody authorized through the console: generation 0, which is
       the pack's own set. Reaching this with a directory that does **not** verify
       with the officer key is a bundle whose generation 0 was re-signed by the
       node, which nothing in this design produces — the chain's origin carries the
       officer's own bytes. So it is a failure, and it says which key signed what
       rather than calling a node-signed set "the set its officer signed". */
    step.fail(
      `${organization}: generation ${newest.generation} is recorded as authorized by nobody and its archived directory is signed by ${set.signerKid} rather than by the officer`,
      undefined,
      fit(`${name}: a generation nobody authorized, signed by this node rather than by its officer`),
    );
    return false;
  }
  if (newest.importedFrom === undefined) {
    step.headline(
      `boundary ${set.hash}: applied through the console by an officer, authorized by ${newest.actor.issuer} (identity attested by the identity provider, not by hardware); signed inside deployment ${digest}`,
      undefined,
      fit(
        `${name}: boundary applied by an officer, authorized by its identity provider — signed inside the deployment`,
      ),
    );
  } else {
    /* A generation an officer **imported** rather than applied (ADR-010 §3.7).
       The set was signed inside the deployment the archive came from, which this
       deployment holds the signing key of only as a retired one — so "signed
       inside deployment <this digest>" would be a claim about the wrong enclave.
       What is true of this generation is two things, and the headline says both:
       the officer of *this* deployment authorized putting it in force, and the
       document it put in force was signed in the deployment the record names. */
    const source =
      newest.importedFrom.evidenceDigest === undefined
        ? (newest.importedFrom.hostname ?? 'a deployment the record does not name')
        : `deployment ${hexDigest(newest.importedFrom.evidenceDigest).slice(0, 12)}`;
    step.headline(
      `boundary ${set.hash}: restored through the console by an officer from the export of ${source} at generation ${newest.importedFrom.generation}, authorized by ${newest.actor.issuer} (identity attested by the identity provider, not by hardware); the set itself was signed in that deployment, by a key ${organization} now holds as retired`,
      undefined,
      fit(`${name}: boundary restored by an officer from an export — signed in the deployment it was exported from`),
    );
  }
  /* Which provider authorized it, and whether this bundle can hold that number
     to anything (SUP-1422). The comparison is the point: the first version of
     this passed on the mere presence of a digest, which said "the version
     <org> had approved" about a number nothing had been checked against
     (CTO review of PR #128). */
  reportIdentityProvider({
    step,
    organization,
    name,
    observed: newest.actor.idpEvidenceDigest,
    pinned: args.trust.store.identityProvider,
    chain: 'the chain',
  });
  return true;
}

/** One record's signature, against the signing keys the node's own document publishes. */
async function recordVerifies(signed: SignedRecord, document: IdentityDocument): Promise<boolean> {
  for (const key of signingKeysOf(document)) {
    try {
      const imported = await importJWK({ ...key.jwk, kid: undefined }, 'ES256');
      const verified = await compactVerify(signed.signature, imported as never, { algorithms: ['ES256'] });
      if (new TextDecoder().decode(verified.payload) === jcs(signed.record as never)) return true;
    } catch {
      // The next key.
    }
  }
  return false;
}

/**
 * Whether a record carries the `actor.*` attributes ADR-010 §2.5 requires.
 *
 * Not "is there an actor object" but "does it say who, with what role, on which
 * token, from which issuer" — a record that named only a subject hash would say a
 * change was authorized without saying what authorized it.
 */
function actorPresent(record: AppliedRecord): boolean {
  const actor = record.actor;
  if (actor === undefined) return false;
  return actor.subjectHash.length > 0 && actor.tokenHash.length > 0 && actor.issuer.length > 0 && actor.role.length > 0;
}

/**
 * Every version the published trust of one organization accounts for, with the
 * role its officer gave that host — exactly the list the node derives its agents
 * from (SUP-1428).
 *
 * The roles are read from the same signed section the node reads them from:
 * `trust.peers[].role` for a peer and `trust.boundary.role` for this
 * organization's own deployment. A section signed before `peers[].role` existed
 * carries none, and `''` is then what the node would have derived too.
 *
 * And the node's **own** deployment under `trust.boundary.evidenceDigest`, which
 * is the version it *runs* and which may deliberately differ from its entry in
 * `approvedDigests`: Laboratory C of the storyboard attests a version its own pack
 * does not approve, so that the refusal can be demonstrated on screen. Leaving it
 * out read every bundle carrying a Laboratory C decision as a forged one. The
 * hostname it is keyed on is the node's own, from the identity document step 3
 * verified — not from the trust section, which carries no hostname because the
 * chart renders it (ADR-007 item 5).
 *
 * Whole rather than filtered to `trust.peers`, which is where the node's own
 * `#approved()` narrows it: a pack pins the Confidential Router and the identity
 * provider in `approvedDigests` too, and neither is an organization. Harmless in
 * the direction this runs — `derivedAgents` skips any host the signed store names
 * no organization for, so the extra entries derive nothing — and one filter fewer
 * to keep in step with the node's.
 *
 * The roles come from the **final** published generation of the trust, while the
 * digests come from every one of them. That holds because `peers[].role` is set
 * when a peer is added and has no edit path: a host's role is the same in every
 * generation that names it at all. An apply that could change a role would need
 * the roles to be carried per generation beside the digests.
 */
function approvalsOf(trust: LoadedTrust, hostname: string | undefined): ApprovedDeployment[] {
  const roles = new Map(trust.peers.map((peer) => [peer.hostname, peer.role ?? '']));
  const own = trust.boundaryEvidenceDigest;
  return [
    ...trust.approvedEver.map((approval) => ({
      hostname: approval.hostname,
      digest: approval.digest,
      role: roles.get(approval.hostname) ?? trust.boundaryRole ?? '',
    })),
    ...(hostname === undefined || own === undefined ? [] : [{ hostname, digest: own, role: trust.boundaryRole ?? '' }]),
  ];
}

/**
 * Rebuild the set this decision was taken against from the two published
 * documents, and refuse a snapshot that is not it (SUP-1428, ADR-003 item 2 as
 * amended).
 *
 * Since the `Cohort::Agent` entities are derived rather than signed, the snapshot
 * in the bundle is the only place they are written down — and a snapshot is a file
 * the node wrote about its own decision. What makes it evidence is that it is
 * reproducible from documents somebody else signed: the **signed entity store**
 * inside the archived policy set, under the officer's file manifest, and the
 * **trust section**, under the officer's signature or an unbroken chain back to
 * it. This rebuilds the evaluated set from those two and compares, entity by
 * entity and byte for byte.
 *
 * Three failures, said differently because they mean different things. A snapshot
 * naming an agent no published section approves is the forged bundle the
 * storyboard demonstrates — it is how a replay could be made to agree with an
 * admission of a version nobody approved. A snapshot whose *other* entities are
 * not the published store's, whether one was added, modified or taken out, is a
 * swapped entity store: a dataset whose `attributeClasses` were widened, an
 * organization re-pointed at another trust domain, a class catalogue put back the
 * way it was before an officer narrowed it. The receipt's `entities.hash` pins the
 * snapshot to the decision, but the node wrote both halves of that pair; what this
 * step is for is the other question, which is whether the facts came from a
 * document somebody else signed.
 *
 * **Several published sets can answer to one meaning hash**, and all of them are
 * tried. The `classes` slot of the officer's sentence compiles into
 * `entities.json` rather than into the policies, so a classes-only apply moves the
 * signed store and leaves the meaning hash exactly where it was (SUP-1412) — a
 * session that saw one carries two generations of one hash with two different
 * stores, and a decision taken after the apply reproduces from the second. A
 * rollback (ADR-010 §3.6) produces two more, under two different signers. Holding
 * the snapshot to whichever of them the bundle happened to list first would read a
 * correct bundle as a forged one.
 *
 * The approvals are every generation the bundle publishes and not the one in
 * force at the end ({@link LoadedTrust.approvedEver}): a decision taken before an
 * officer revoked a version was taken against the agent that version had, and
 * holding it to the narrower section would read a correct bundle as a forged one.
 * What that costs is stated rather than hidden — inside one session, this proves
 * the agent was approved at *some* generation the bundle carries, not at the
 * instant of the decision. The instant is what `entities.hash` on the receipt
 * pins, and the receipt is signed.
 *
 * A bundle with no trust section for the organization is not failed here: step 2
 * has already said so in its own words, and a second sentence about one missing
 * file would be the same finding twice.
 */
async function rebuildsFromWhatIsPublished(args: {
  step: StepRecorder;
  trusts: readonly LoadedTrust[];
  documents: ReadonlyMap<string, IdentityDocument>;
  organization: string;
  /** Every archived set of this organization whose meaning hash the receipt names. */
  candidates: readonly PolicySet[];
  store: EntityStore;
  entitiesFile: string;
  shown: string;
}): Promise<boolean> {
  const { step, organization, candidates, store, entitiesFile, shown } = args;
  const trust = args.trusts.find((candidate) => candidate.organization === organization);
  /* Nothing to rebuild from, and nothing said about it here. A bundle with no
     officer-signed trust section or no verified identity document for this
     organization has already been reported by steps 2 and 3 in their own words, and
     the node's own agent is keyed on the hostname that document names — so without
     it this check could only guess, and a guess here reads a correct bundle as a
     forged one. */
  if (trust === undefined) return true;
  /* And nothing said about an organization whose trust **in force** is not in the
     bundle, for the same reason and one step further in (SUP-1452). The approvals
     that are here are not the ones the evaluated set was derived from: an agent
     the applied generation approved is an agent the officer-signed section
     accounts for nowhere, so holding the snapshot to what is left would report a
     correct bundle as a forged one. Step 2 has said which generation is missing,
     and that is a missing part rather than a refuted claim. */
  if (trust.incomplete !== undefined) return true;
  const hostname = args.documents.get(organization)?.hostname;
  if (hostname === undefined) return true;

  const approved = approvalsOf(trust, hostname);
  const refusals: Refusal[] = [];
  for (const candidate of candidates) {
    const refusal = await reproducedBy({ candidate, store, approved, organization });
    if (refusal === undefined) return true;
    refusals.push(refusal);
  }

  /* The first candidate's answer, which is generation 0's wherever there is only
     one. Several is the classes-only case above, and then none of them reproduced
     the snapshot — said as one sentence with the count, because "three sets of this
     meaning hash and none of them" is the fact, and three paragraphs about three
     sets would bury it. */
  const [first] = refusals;
  if (first === undefined) return true;
  const several = refusals.length > 1 ? ` (none of the ${refusals.length} published sets of that meaning hash do)` : '';
  step.fail(`${entitiesFile}: ${first.line}${several}`, undefined, fit(`${shown}: ${first.camera}`));
  return false;
}

/** Why one published set does not reproduce a snapshot, in the step's two voices. */
interface Refusal {
  readonly line: string;
  readonly camera: string;
}

/**
 * Whether one published policy set, with the trust beside it, reproduces this
 * snapshot — and the reason it does not.
 *
 * `undefined` is the pass. Split out of {@link rebuildsFromWhatIsPublished} so a
 * caller can ask the question of each set that answers to the receipt's meaning
 * hash without the reporting happening once per set.
 */
async function reproducedBy(args: {
  candidate: PolicySet;
  store: EntityStore;
  approved: readonly ApprovedDeployment[];
  organization: string;
}): Promise<Refusal | undefined> {
  const { candidate, store, approved, organization } = args;

  const signedBytes = candidate.files.read(POLICY_SET_FILE.entities);
  if (signedBytes === undefined) {
    return {
      line: `the archived policy set of ${organization} carries no ${POLICY_SET_FILE.entities}, so there is no signed store to rebuild the evaluated set from`,
      camera: 'the archived policy set carries no signed entity store',
    };
  }

  let signed: EntityStore;
  try {
    signed = await buildStore(JSON.parse(signedBytes.toString('utf8')) as Entities);
  } catch (cause) {
    return {
      line: `the signed entity store of ${organization} does not parse: ${messageOf(cause)}`,
      camera: 'the signed entity store of the archived policy set does not parse',
    };
  }

  /* The agents the published trust means, by id and by their whole canonical form,
     beside the entities the officer signed in the same two terms. Both are compared
     by canonical form and not by id: an entity whose id is right and whose
     attributes are not is the swapped store this step exists to catch, and the
     officer's own signature over the file is what says which attributes are right. */
  const derived = new Map(derivedAgents(signed, approved).map((entity) => [entityKey(entity), jcs(entity as never)]));
  const published = new Map(signed.entities.map((entity) => [entityKey(entity), jcs(entity as never)]));

  for (const entity of store.entities) {
    const key = entityKey(entity);
    const canonical = jcs(entity as never);
    /* Signed verbatim: a pre-SUP-1428 set carries its agents inside `entities.json`
       under the officer's file manifest, and for such a bundle the snapshot is the
       signed store and nothing is derived. Those recordings have to keep verifying,
       so what the officer signed is allowed whatever the trust says — the manifest
       is what vouches for it. */
    if (published.get(key) === canonical) continue;
    const expected = derived.get(key) ?? published.get(key);
    if (expected === undefined) {
      return {
        line: `it names ${key}, which neither the signed entity store of ${organization} nor its published trust accounts for`,
        camera: 'the archived entity set names an entity the published documents do not account for',
      };
    }
    if (canonical !== expected) {
      return {
        line: `${key} is ${canonical} and the published documents of ${organization} mean ${expected}`,
        camera: 'an entity of the archived set is not the one the published documents mean',
      };
    }
  }

  /* And nothing the officer signed may be missing. The direction above catches an
     entity added to a snapshot or edited in it; this catches one taken out — a
     dataset dropped so that a `resource` pre-check would pass. Agents excepted,
     because a revoked version is legitimately absent from a snapshot the signed
     store of a pre-SUP-1428 bundle still names. */
  const taken = [...published.keys()]
    .filter((key) => !key.startsWith(`${AGENT_TYPE}::`))
    .filter((key) => !store.entities.some((entity) => entityKey(entity) === key))
    .sort();
  if (taken.length > 0) {
    return {
      line: `the signed entity store of ${organization} names ${taken.join(', ')} and the archived set does not`,
      camera: 'the archived entity set is missing an entity the signed store names',
    };
  }

  return undefined;
}

async function replay(
  args: CedarCheckParams & { receipt: Receipt; sets: ReadonlyMap<string, PolicySet[]> },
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

  const generations = args.sets.get(organization) ?? [];
  if (generations.length === 0) {
    step.missing(
      `${where}: no archived policy set of ${organization}, so its decision cannot be replayed`,
      undefined,
      noArchivedSet(args, organization),
    );
    return false;
  }
  const policyHash = text(receipt.attributes['policy.hash']);
  // The generation this decision was reached under, by its meaning hash. A
  // session that saw an officer apply a change carries two sets, and a decision
  // replayed against the other one would be a decision replayed against a
  // boundary that was not in force when it was taken (ADR-010 §2.2).
  /* Every archived set of that meaning hash, and the first of them to replay
     against. The policies, the schema and the language version are what the hash is
     taken over, so any of them evaluates this request identically — what they can
     differ in is the signed entity store, which the `classes` slot compiles into
     and which a classes-only apply moves without moving the hash (SUP-1412). The
     rebuild below is the only reader that cares which. */
  const candidates = generations.filter((candidate) => candidate.hash === policyHash);
  const [set] = candidates;
  if (set === undefined) {
    step.fail(
      `${where}: the evaluation names policy set ${String(policyHash)} and the archived set(s) mean ${generations.map((candidate) => candidate.hash).join(', ')}`,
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
    if (!(await rebuildsFromWhatIsPublished({ ...args, organization, candidates, store, entitiesFile, shown }))) {
      return false;
    }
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
