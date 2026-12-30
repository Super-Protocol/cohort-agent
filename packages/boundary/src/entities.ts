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
