import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Entities, EntityJson } from '@cedar-policy/cedar-wasm/nodejs';
import * as cedar from '@cedar-policy/cedar-wasm/nodejs';

import { CEDAR_ENTITY_TYPES } from './cedar-schema.js';
import { BoundaryError } from './errors.js';
import { type JsonValue, sha256OfJson } from './hash.js';

/**
 * The entity store one organization evaluates with.
 *
 * Entities are slow-changing facts from the organization pack: the
 * organization itself, its datasets and attribute classes, its own agent, and
 * the approved peer agents and peer datasets with the trust domains and digests
 * the pack records. Nothing a peer says at handshake time enters this store —
 * a peer does not get to tell a node how its own dataset is classified.
 *
 * The store is snapshotted into the session bundle for every evaluation, because
 * a replay needs the facts as well as the policies (ADR-003 item 2).
 */
export interface EntityStore {
  readonly entities: Entities;
  /** `sha256:<hex>` over the canonical entity set — recorded in every receipt. */
  readonly hash: string;
}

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
 * It is derived from the pack's trust domain and the approved digest, so the
 * principal of an incoming request is always an entity the pack already
 * describes. The per-process instance is not part of it.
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

/**
 * The role this organization's officer gave an approved peer's agent.
 *
 * `entities.json` is one of the files the policy set's signed manifest hashes,
 * so this is the **organization's own** statement about who its peers are, under
 * the same officer signature as the rules — not a peer's statement about itself.
 * That distinction is what makes the value publishable and what makes it usable
 * before a handshake: a node may say "my officer approved this trust domain as a
 * laboratory" at start-up, and may never say what a peer is on the peer's word
 * (SUP-1352).
 *
 * `undefined` when the set names no agent of that trust domain, or names one
 * with no role, because a role is not a value to default: the surface reading
 * this renders the absence instead.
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

/** The trust domain of a SPIFFE ID, which is the hostname a pack records. */
const TRUST_DOMAIN = /^spiffe:\/\/([^/]+)\//;

/**
 * The agents a pack approves and its own entity store does not name
 * (SUP-1417).
 *
 * One signed pack carries two halves that have to agree about the same fact. The
 * trust section says which digest is approved for which host; the entity store
 * says who the agent at that host *is* — and the id that joins them embeds the
 * first twelve hex of the digest ({@link agentSpiffeId}), so an approved version
 * whose agent nobody described is a principal the engine has never heard of. That
 * is not a refusal: the engine stops such a request at the pre-check
 * with an ERROR, because Cedar would otherwise evaluate an attribute-less entity
 * and **allow** it. Either way no exchange with that host can ever be admitted.
 *
 * The two halves are produced at different times — digests are read back from a
 * deployment, `entities.json` is written and signed with the rules — and nothing
 * used to hold them to each other. On the recording stand the listing was re-pinned
 * to `0.2.1`, the trust sections took the new digest and the entity stores kept the
 * previous one, and every handshake of the stand ran the four checks, passed them,
 * and then ERRORed at `error.pre-check` on a principal that did not exist.
 *
 * The own deployment is in `approved` like any other: a pack approves its own
 * digest for its own host, and the node is the principal of every exchange it
 * requests.
 *
 * Returns the missing ids, sorted, so a caller can name each of them.
 */
export function missingAgentEntities(
  store: EntityStore,
  approved: readonly { hostname: string; digest: string }[],
): string[] {
  const missing = new Set<string>();
  for (const { hostname, digest } of approved) {
    const id = agentSpiffeId({ trustDomain: hostname, component: 'node', evidenceDigest: digest });
    if (!hasEntity(store, { type: AGENT_TYPE, id })) missing.add(id);
  }
  return [...missing].sort();
}
