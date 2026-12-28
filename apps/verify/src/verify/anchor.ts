import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { jcs } from '@cohort-agent/receipts';
import type { JWK } from 'jose';
import { isDirectory, messageOf } from './bundle.js';

/**
 * What one organization's trust is anchored to, outside the bundle.
 *
 * A bundle carries the officer-signed trust section it was verified against, and that signature
 * proves nothing on its own: the officer's **public key travels with the thing it signs**, so a
 * pack, an officer key, a pinned root and a set of evidence bundles all produced by one party
 * verify against each other perfectly. The issue asks for "a receipt bundle directory *and the
 * pinned trusted roots*" for exactly this reason, and the storyboard's claim names where those
 * come from: the public repository.
 *
 * So the anchor is a directory of `<organization>/pack.json` — by default the repository's own
 * `policies/`, which is what a sceptic cloned. The officer key id and JWK in the bundle must be the
 * ones published there, and every root the bundle's trust section pins must be a root published
 * there for the same cloud. A forger can copy a public officer key; it cannot sign a trust section
 * with one, and that is the whole of the anchor.
 */
export interface AnchoredOrganization {
  organization: string;
  officer: { kid: string; jwk: JWK };
  /** Every root the anchor publishes, by cloud, as `sha256/<base64url>` of the certificate DER. */
  rootFingerprints: ReadonlyMap<string, readonly string[]>;
}

export interface TrustAnchor {
  /** Where it was read from, printed in the report so a reader knows what was anchored to what. */
  directory: string;
  organizations: ReadonlyMap<string, AnchoredOrganization>;
}

export class TrustAnchorError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TrustAnchorError';
  }
}

interface AnchorPack {
  organization?: unknown;
  officer?: { kid?: unknown; jwk?: unknown };
  trust?: { roots?: unknown };
}

/**
 * Read `<dir>/<organization>/pack.json` for every organization the anchor publishes.
 *
 * A directory with no readable pack at all is refused rather than treated as an empty anchor: an
 * anchor that knows nothing would silently anchor nothing, and "verified against the roots that
 * came with the bundle" is the one sentence this tool must not be able to say.
 */
export async function loadTrustAnchor(directory: string): Promise<TrustAnchor> {
  if (!(await isDirectory(directory))) {
    throw new TrustAnchorError(`${directory} is not a directory`);
  }

  const organizations = new Map<string, AnchoredOrganization>();
  for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (!entry.isDirectory()) continue;
    const path = join(directory, entry.name, 'pack.json');
    let pack: AnchorPack;
    try {
      pack = JSON.parse(await readFile(path, 'utf8')) as AnchorPack;
    } catch {
      // A directory without a pack is not an error: `policies/` also holds a README and the
      // officer's own signing material.
      continue;
    }
    const anchored = anchoredFrom(pack);
    if (anchored === undefined) {
      throw new TrustAnchorError(`${path} declares no organization and officer key`);
    }
    organizations.set(anchored.organization, anchored);
  }

  if (organizations.size === 0) {
    throw new TrustAnchorError(`${directory} publishes no <organization>/pack.json`);
  }
  return { directory, organizations };
}

function anchoredFrom(pack: AnchorPack): AnchoredOrganization | undefined {
  const organization = pack.organization;
  const kid = pack.officer?.kid;
  const jwk = pack.officer?.jwk;
  if (typeof organization !== 'string' || organization.length === 0) return undefined;
  if (typeof kid !== 'string' || kid.length === 0 || jwk === null || typeof jwk !== 'object') return undefined;

  const rootFingerprints = new Map<string, string[]>();
  const roots = pack.trust?.roots;
  if (Array.isArray(roots)) {
    for (const root of roots as Array<{ cloud?: unknown; fingerprint?: unknown }>) {
      if (typeof root.cloud !== 'string' || typeof root.fingerprint !== 'string') continue;
      const forCloud = rootFingerprints.get(root.cloud) ?? [];
      forCloud.push(root.fingerprint);
      rootFingerprints.set(root.cloud, forCloud);
    }
  }

  return { organization, officer: { kid, jwk: jwk as JWK }, rootFingerprints };
}

/** Whether two published keys are the same key, down to the bytes a reader would compare. */
export function sameKey(a: JWK, b: JWK): boolean {
  try {
    return jcs(a) === jcs(b);
  } catch {
    return false;
  }
}

/**
 * Where the anchor is when nobody passed `--trust`.
 *
 * Two places, in order: `policies/` beside the installed CLI — which is where the image carries it
 * — and then the nearest `policies/` above the CLI's own directory, which is where a clone has it.
 * Neither is a guess about the caller's working directory: a bundle is usually somewhere else
 * entirely, and an anchor resolved from `cwd` would change meaning with it.
 */
export async function defaultAnchorDirectory(from = dirname(fileURLToPath(import.meta.url))): Promise<string | null> {
  let current = resolve(from);
  for (let depth = 0; depth < 8; depth += 1) {
    const candidate = join(current, 'policies');
    if (await hasPacks(candidate)) return candidate;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

async function hasPacks(directory: string): Promise<boolean> {
  if (!(await isDirectory(directory))) return false;
  try {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      try {
        JSON.parse(await readFile(join(directory, entry.name, 'pack.json'), 'utf8'));
        return true;
      } catch {
        // Keep looking; one unreadable pack does not disqualify a directory.
      }
    }
  } catch (cause) {
    throw new TrustAnchorError(`${directory} could not be read: ${messageOf(cause)}`);
  }
  return false;
}
