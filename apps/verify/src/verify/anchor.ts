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

/** Key material found in a pack: where it is, and what it is, both for the refusal message. */
export interface KeyMaterial {
  /** Dotted path from the pack's root, e.g. `credentials.modelApiKey`. */
  path: string;
  what: string;
}

/**
 * Property names that are a credential wherever they appear, compared with `-` and `_` removed.
 *
 * A denylist rather than an allowlist of the three parts the anchor reads, because an anchor pack
 * *is* the deployed pack minus `credentials`: it keeps the peers, the approved digests, the
 * boundary and the model dependency, and refusing everything the anchor does not read would refuse
 * every real pack.
 *
 * `credentials` is on this list, which is what makes the subtraction below checkable rather than
 * trusted: the pack's one credential section is refused by its own name, so a pack that kept it
 * cannot load as an anchor and cannot land under `recordings/` (SUP-1296).
 */
const CREDENTIAL_NAMES = new Set([
  'accesstoken',
  'apikey',
  'authorization',
  'clientsecret',
  'credential',
  'credentials',
  'oidcclientsecret',
  'passphrase',
  'password',
  'privatekey',
  'refreshtoken',
  'secret',
  'secretkey',
  'token',
]);

/** The private members of a JWK, by the names RFC 7517 and RFC 7518 give them. */
const JWK_PRIVATE_MEMBERS = ['d', 'p', 'q', 'dp', 'dq', 'qi', 'k'] as const;

/**
 * Key material anywhere in a pack, named by its path, or `undefined` for a pack fit to publish.
 *
 * The anchor reads three parts of a pack — `organization`, `officer.{kid,jwk}` and `trust.roots` —
 * and a deployed pack carries more. One of those parts is a live credential: `credentials` holds
 * the Confidential Router API key, which travels in the organization pack "and nowhere else"
 * (architecture 1, ADR-004 item 6). A recording commits the deployed packs beside it so that a
 * sceptic has the per-cloud roots the templates under `policies/` cannot carry
 * (`recordings/<date>/anchor/<organization>/pack.json`, SUP-1252), so a pack committed verbatim
 * would publish that key in a public repository.
 *
 * `credentials` needs no case of its own: the name is on the denylist below, so it is refused the
 * way any other credential is, wherever it sits. `trust.model` is **not** refused — it carries the
 * base path, the model name and the sampling settings, which are the reproducibility claim and are
 * published on purpose (SUP-1296).
 *
 * Exported because the same rule is what the recordings gate asserts over everything committed
 * under `recordings/` (ADR-007 item 3): the loader stops a key from being *read* as an anchor, and
 * the gate stops one from *landing* by PR.
 */
export function keyMaterialIn(pack: unknown): KeyMaterial | undefined {
  const jwk = objectAt(objectAt(pack, 'officer'), 'jwk');
  if (jwk !== undefined) {
    if (jwk.kty === 'oct')
      return { path: 'officer.jwk.kty', what: "a symmetric key where the officer's public key belongs" };
    for (const member of JWK_PRIVATE_MEMBERS) {
      if (jwk[member] !== undefined) {
        return { path: `officer.jwk.${member}`, what: "a private member of the officer's signing key" };
      }
    }
  }

  return namedCredentialIn(pack, '');
}

/**
 * The anchor pack a deployed pack is published as: the deployed pack minus `credentials`.
 *
 * The one transformation a recording applies before committing its packs beside the bundle
 * (SUP-1252), here rather than in a README step, so that the thing that produces a recording's
 * anchor and the thing that refuses a bad one cannot drift apart. It refuses rather than redacts
 * if anything else in the pack is a credential: a stripper that returned a pack it could not
 * promise was clean would be the hole this exists to close.
 *
 * The subtraction is a top-level one because `credentials` is an unsigned sibling of `trust`
 * (SUP-1296). Until then it took `trust.model` out of the signed section instead, which published
 * a pack whose trust section no longer matched its own signature and left the key inside the
 * session bundle regardless — that is what moving the key fixed, and this is what the fix left
 * here.
 *
 * What it leaves behind is the whole of the rest, `trust.model` and `trustSignature` included. The
 * anchor itself never verifies that signature — the signed trust section travels in the bundle, in
 * `trust/<organization>.approved-digests.json`, and `verify` checks it there against the officer
 * key published here. That comparison is the whole job of an anchor, and it is why the published
 * trust section has to be the signed bytes and not a subset of them.
 */
export function anchorPackFrom(pack: unknown): unknown {
  if (pack === null || typeof pack !== 'object' || Array.isArray(pack)) {
    throw new TrustAnchorError('an anchor pack is built from an organization pack object');
  }
  const stripped = Object.fromEntries(
    Object.entries(pack as Record<string, unknown>).filter(([key]) => key !== 'credentials'),
  );

  const secret = keyMaterialIn(stripped);
  if (secret !== undefined) {
    throw new TrustAnchorError(
      `this pack carries ${secret.path} — ${secret.what}. Removing credentials is not enough to make ` +
        'it publishable; take the credential out of the pack at the source.',
    );
  }
  return stripped;
}

function objectAt(value: unknown, key: string): Record<string, unknown> | undefined {
  if (value === null || typeof value !== 'object') return undefined;
  const nested = (value as Record<string, unknown>)[key];
  if (nested === null || typeof nested !== 'object' || Array.isArray(nested)) return undefined;
  return nested as Record<string, unknown>;
}

/** The first property whose *name* says it is a credential, wherever it is nested. */
function namedCredentialIn(value: unknown, path: string): KeyMaterial | undefined {
  if (value === null || typeof value !== 'object') return undefined;
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) {
      const found = namedCredentialIn(item, `${path}[${index}]`);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    const here = path === '' ? key : `${path}.${key}`;
    if (CREDENTIAL_NAMES.has(key.toLowerCase().replaceAll(/[-_]/g, ''))) {
      return { path: here, what: 'key material, by the name it is under' };
    }
    const found = namedCredentialIn(nested, here);
    if (found !== undefined) return found;
  }
  return undefined;
}

/**
 * Read `<dir>/<organization>/pack.json` for every organization the anchor publishes.
 *
 * A directory with no readable pack at all is refused rather than treated as an empty anchor: an
 * anchor that knows nothing would silently anchor nothing, and "verified against the roots that
 * came with the bundle" is the one sentence this tool must not be able to say.
 *
 * A pack that carries key material is refused for the other reason: an anchor is published, and
 * `keyMaterialIn` says which field makes this one unpublishable (SUP-1295, SUP-1296).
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
    // Refused by name rather than read past: a loader that quietly ignored the field would leave
    // a live Router key in the repository and still print VERIFIED over the recording carrying it.
    const secret = keyMaterialIn(pack);
    if (secret !== undefined) {
      throw new TrustAnchorError(
        `${path} carries ${secret.path} — ${secret.what}. An anchor pack is the deployed pack minus ` +
          'credentials: the anchor reads organization, officer.kid, officer.jwk and trust.roots, and ' +
          'nothing else in it may be a credential. Strip the field before committing the pack.',
      );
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
