import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Entities, EntityJson } from '@cedar-policy/cedar-wasm/nodejs';
import * as cedar from '@cedar-policy/cedar-wasm/nodejs';

import { CEDAR_ENTITY_TYPES } from './cedar-schema.js';
import { BoundaryError } from './errors.js';
import { type JsonValue, sha256OfJson } from './hash.js';

/**
 * An entity set, with the hash that identifies it.
 *
 * Two different sets are carried in this type, and the difference is the whole of
 * SUP-1428. The **signed store** is `entities.json`: the facts a re-pin does not
 * move — one `Cohort::Organization` per approved trust domain, the datasets and
 * the attribute classes, and no agents. The **evaluated set** is that store plus
 * the `Cohort::Agent` entities {@link evaluatedStore} derives from the trust in
 * force, and it is what an engine is built on and what a receipt's
 * `entities.hash` names.
 *
 * Nothing a peer says at handshake time enters either — a peer does not get to
 * tell a node how its own dataset is classified, nor what it is.
 *
 * The evaluated set is snapshotted into the session bundle for every evaluation,
 * because a replay needs the facts as well as the policies (ADR-003 item 2).
 */
export interface EntityStore {
  readonly entities: Entities;
  /** `sha256:<hex>` over the canonical entity set — recorded in every receipt. */
  readonly hash: string;
}

/** The signed store of a policy set directory — `entities.json`, as the officer signed it. */
export async function loadEntityStore(directory: string): Promise<EntityStore> {
  const path = join(directory, 'entities.json');
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (cause) {
    throw new BoundaryError('entities', `entities.json is missing: ${path}`, [String(cause)]);
  }

  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (cause) {
    throw new BoundaryError('entities', 'entities.json is not JSON', [String(cause)]);
  }
  if (!Array.isArray(value)) {
    throw new BoundaryError('entities', 'entities.json must be a Cedar entity array');
  }

  const parsed = cedar.checkParseEntities({ entities: value as Entities });
  if (parsed.type === 'failure') {
    throw new BoundaryError(
      'entities',
      'entities.json is not a valid Cedar entity set',
      parsed.errors.map((error) => error.message),
    );
  }

  return await buildStore(value as Entities);
}

/** Build a store from entities already in memory, with its hash. */
export async function buildStore(entities: Entities): Promise<EntityStore> {
  const keys = new Set<string>();
  for (const entity of entities) {
    const key = entityKey(entity);
    if (keys.has(key)) throw new BoundaryError('entities', `the entity ${key} is declared twice`);
    keys.add(key);
  }
  return { entities, hash: await sha256OfJson(entities as unknown as JsonValue) };
}

/** Cedar's own `Type::"id"` notation, the stable key for an entity. */
export function entityKey(entity: EntityJson): string {
  const uid = '__entity' in entity.uid ? entity.uid.__entity : entity.uid;
  return `${uid.type}::"${uid.id}"`;
}

/** Whether a uid is present in a store — the engine's pre-check uses it. */
export function hasEntity(store: EntityStore, uid: { type: string; id: string }): boolean {
  const key = `${uid.type}::"${uid.id}"`;
  return store.entities.some((entity) => entityKey(entity) === key);
}

/**
 * The stable SPIFFE ID of a node's agent (architecture 4.1, ADR-005):
 * `spiffe://<trust-domain>/cohort-agent/<role>/<first 12 hex of the digest>`.
 *
 * It is derived from the trust domain and the approved digest, and since
 * SUP-1428 that is literally how the entity is made: {@link evaluatedStore}
 * synthesizes one `Cohort::Agent` per approved `(hostname, digest)`, so the
 * principal of an admitted request is always an entity the trust in force
 * approves. The per-process instance is not part of it.
 *
 * `component` is the container this identity belongs to (`node`), not the
 * organization's role: the role is an attribute of the `Agent` entity, where a
 * policy can read it.
 */
export function agentSpiffeId(args: { trustDomain: string; component: string; evidenceDigest: string }): string {
  const digest12 = args.evidenceDigest.toLowerCase().slice(0, 12);
  if (!/^[0-9a-f]{12}$/.test(digest12)) {
    throw new BoundaryError('entities', `"${args.evidenceDigest}" is not a hex evidence digest`);
  }
  return `spiffe://${args.trustDomain}/cohort-agent/${args.component}/${digest12}`;
}

export const AGENT_TYPE = CEDAR_ENTITY_TYPES.agent;
export const DATASET_TYPE = CEDAR_ENTITY_TYPES.dataset;
export const ORGANIZATION_TYPE = CEDAR_ENTITY_TYPES.organization;

/**
 * One approved version: the digest this organization approved for a host, and the
 * role its officer gives that host.
 *
 * The digest comes from the signed trust section — `trust.approvedDigests`, or an
 * applied generation of it. The role comes from the same document:
 * `trust.boundary.role` for this organization's own deployment and
 * `trust.peers[].role` for a peer, which is where a role has always lived for the
 * node itself and is now where it lives for a peer too (SUP-1428).
 *
 * Empty where the officer named none, which is a rendered absence rather than a
 * refusal: no policy dereferences `principal.role`, so a missing role costs a
 * label on a screen and never a decision. {@link peerRoleOf} answers `undefined`
 * for it, and the surface reading that renders the absence.
 */
export interface ApprovedDeployment {
  readonly hostname: string;
  readonly digest: string;
  /** The role this organization's officer gives that trust domain, or `''`. */
  readonly role: string;
}

/** The trust domain of a SPIFFE ID, which is the hostname a pack records. */
const TRUST_DOMAIN = /^spiffe:\/\/([^/]+)\//;

/**
 * The role this organization's officer gave an approved peer's agent.
 *
 * Read off the evaluated set, where the agent is the one
 * {@link evaluatedStore} derived from the trust section — which is the
 * **organization's own** signed statement about who its peers are, not a peer's
 * statement about itself. That distinction is what makes the value publishable and
 * what makes it usable before a handshake: a node may say "my officer approved
 * this trust domain as a laboratory" at start-up, and may never say what a peer is
 * on the peer's word (SUP-1352).
 *
 * `undefined` when the set names no agent of that trust domain, or names one with
 * no role, because a role is not a value to default: the surface reading this
 * renders the absence instead.
 */
export function peerRoleOf(store: EntityStore, trustDomain: string): string | undefined {
  for (const entity of store.entities) {
    const uid = '__entity' in entity.uid ? entity.uid.__entity : entity.uid;
    if (uid.type !== AGENT_TYPE) continue;
    if (TRUST_DOMAIN.exec(uid.id)?.[1] !== trustDomain) continue;
    const role = entity.attrs.role;
    if (typeof role === 'string' && role.length > 0) return role;
  }
  return undefined;
}

/**
 * The organization entry the officer signed for a trust domain.
 *
 * What a derived agent is a child of. Structural rather than decorative: the
 * schema says `entity Agent in [Organization]`, so an agent synthesized for a
 * trust domain the signed store describes nowhere would be an agent with no
 * organization — and which organization a host belongs to is a fact about the
 * cohort that only the officer can state.
 */
export function organizationOf(store: EntityStore, trustDomain: string): { id: string } | undefined {
  for (const entity of store.entities) {
    const uid = '__entity' in entity.uid ? entity.uid.__entity : entity.uid;
    if (uid.type !== ORGANIZATION_TYPE) continue;
    if (entity.attrs.trustDomain === trustDomain) return { id: uid.id };
  }
  return undefined;
}

/**
 * The approved hosts whose organization the signed store does not name
 * (SUP-1417, reduced by SUP-1428).
 *
 * One signed pack used to carry two halves that had to agree about the same fact:
 * the trust section said which digest was approved for which host, and the entity
 * store said who the agent at that host *is* — with the digest embedded in the id
 * ({@link agentSpiffeId}), so a re-pin that moved the first and left the second
 * produced a principal the engine had never heard of. That is not a refusal: the
 * engine stops such a request at the pre-check with an ERROR, because Cedar would
 * otherwise evaluate an attribute-less entity and **allow** it.
 *
 * The digest half is no longer restated in the store, so that pair cannot come
 * apart. What is left is the half only the officer can say: an approved trust
 * domain needs an organization entry, because the agent derived for it is a child
 * of that organization and there is nothing to default it to. An approved host
 * without one gets no agent and can never be admitted, which is a refusal at
 * `make-pack` time and at start-up rather than one handshake at a time.
 *
 * Returns the hostnames, sorted, so a caller can name each of them.
 */
export function approvedWithoutOrganization(store: EntityStore, approved: readonly ApprovedDeployment[]): string[] {
  const missing = new Set<string>();
  for (const { hostname } of approved) {
    if (organizationOf(store, hostname) === undefined) missing.add(hostname);
  }
  return [...missing].sort();
}

/**
 * The `Cohort::Agent` entities an approved trust section means (SUP-1428).
 *
 * One agent per approved `(hostname, digest)`: the id from {@link agentSpiffeId},
 * the Cedar parent from the organization entry the officer signed, the
 * `deploymentDigest` from the approval itself and the `role` the approval carries.
 * An approved host with no organization entry is skipped here and named by
 * {@link approvedWithoutOrganization}, which is the refusal — this function is
 * total so that a caller can build the set and report the gap separately.
 *
 * Sorted by id and deduplicated, because the set is hashed: two nodes handed the
 * same store and the same approvals, in whatever order each read them, must
 * produce the same bytes or `verify` could not rebuild what a receipt names. The
 * first approval of an id wins, which matters only for the role — the digest is
 * inside the id.
 */
export function derivedAgents(store: EntityStore, approved: readonly ApprovedDeployment[]): EntityJson[] {
  const agents = new Map<string, EntityJson>();
  for (const { hostname, digest, role } of approved) {
    const organization = organizationOf(store, hostname);
    if (organization === undefined) continue;
    const id = agentSpiffeId({ trustDomain: hostname, component: 'node', evidenceDigest: digest });
    if (agents.has(id)) continue;
    agents.set(id, {
      uid: { type: AGENT_TYPE, id },
      attrs: { role, deploymentDigest: digest.toLowerCase() },
      parents: [{ type: ORGANIZATION_TYPE, id: organization.id }],
    } as EntityJson);
  }
  /* Sorted by code unit and not by `localeCompare`, which is collation- and
     ICU-dependent: the order is hashed, so "the same bytes on any node" has to mean
     the same bytes on a node built without full ICU too. */
  return [...agents.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([, entity]) => entity);
}

/**
 * The `Cohort::Agent` entities a signed store names itself, which since SUP-1428
 * it must not.
 *
 * A pre-amendment set restates the digests the trust section already carries —
 * the pair this change exists to remove — so a deployment mounted with one is
 * refused rather than merged with: {@link evaluatedStore} would otherwise either
 * collide with its own derived agent or silently evaluate against whichever of
 * the two statements happened to be there.
 *
 * Returns the ids, sorted, so a caller can name each of them.
 */
export function signedAgents(store: EntityStore): string[] {
  return store.entities
    .map((entity) => ('__entity' in entity.uid ? entity.uid.__entity : entity.uid))
    .filter((uid) => uid.type === AGENT_TYPE)
    .map((uid) => uid.id)
    .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
}

/**
 * The set a decision is taken against: the signed store **plus** the agents the
 * trust in force approves (ADR-003 item 2, amended by SUP-1428).
 *
 * The officer signs the slow-changing facts; the trust section says which
 * versions may ask. Keeping the agents derived is what makes *approve a version*
 * on the console take effect at the next handshake and survive a restart with no
 * re-signed store, and what stops a re-pin from stranding an entity store that
 * restates digests it cannot know.
 *
 * The derived agents are appended after the signed entities rather than merged
 * into their order: the signed store's own order is the document the officer
 * signed and is left exactly as it is, so the only thing that moves the evaluated
 * set's hash is the trust in force.
 *
 * A store that already names an agent — a hand-written set, or one signed before
 * this change — is refused by name, because the two statements are the pair this
 * change exists to remove and a caller is owed the one thing that repairs it: a
 * re-signed `entities.json` with the agents taken out. Left to `buildStore` it
 * would have been a duplicate-entity error where the approvals happened to name
 * the same version and a silent merge where they did not.
 */
export async function evaluatedStore(
  store: EntityStore,
  approved: readonly ApprovedDeployment[],
): Promise<EntityStore> {
  const named = signedAgents(store);
  if (named.length > 0) {
    throw new BoundaryError(
      'entities',
      `entities.json names ${named.length === 1 ? 'the agent' : 'the agents'} ${named.join(', ')}; since SUP-1428 the agents are derived from the approved digests and the signed store must name none`,
      named,
    );
  }
  return await buildStore([...store.entities, ...derivedAgents(store, approved)] as Entities);
}
