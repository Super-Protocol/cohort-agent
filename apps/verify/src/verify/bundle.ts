import { readdir, readFile, stat } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { type BundleManifest, MANIFEST_FILE } from '@cohort-agent/receipts';

/**
 * A receipt bundle on disk, in the layout of ADR-006 decision 5 (architecture 7.1).
 *
 * Read once, held in memory, and handed to the steps. Two rules make the rest of this tool
 * simple to reason about:
 *
 * - **Nothing is read outside the directory.** Every path a bundle names — a node, an
 *   organization, a message hash — ends up as a file name, and a bundle is a document a stranger
 *   hands you. `#resolve` refuses a key that escapes, so a manifest naming `../../etc/passwd`
 *   is a finding rather than a read.
 * - **A missing file is an answer, not an exception.** `verify` prints "not proven" for what a
 *   bundle lacks, so every accessor here is total and the steps decide what absence means.
 */
export class BundleReadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BundleReadError';
  }
}

/** The officer-signed trust section of an organization pack, as it travels in `trust/`. */
export interface BundleTrustSection {
  organization: string;
  /** `OrganizationPackTrustSection`, verified by `TrustStore.load` in step 2. */
  raw: unknown;
}

export class Bundle {
  private constructor(
    readonly dir: string,
    readonly manifest: BundleManifest,
    /** Every file on disk, relative to the bundle root, with `/` separators, manifest excluded. */
    readonly files: readonly string[],
    readonly contents: ReadonlyMap<string, Buffer>,
  ) {}

  static async open(dir: string): Promise<Bundle> {
    let manifestText: string;
    try {
      manifestText = await readFile(join(dir, MANIFEST_FILE), 'utf8');
    } catch (cause) {
      throw new BundleReadError(`${join(dir, MANIFEST_FILE)} cannot be read: ${messageOf(cause)}`);
    }
    let manifest: BundleManifest;
    try {
      manifest = JSON.parse(manifestText) as BundleManifest;
    } catch (cause) {
      throw new BundleReadError(`${MANIFEST_FILE} is not JSON: ${messageOf(cause)}`);
    }
    if (typeof manifest.sessionId !== 'string' || manifest.files === null || typeof manifest.files !== 'object') {
      throw new BundleReadError(`${MANIFEST_FILE} is not a bundle manifest`);
    }

    const contents = new Map<string, Buffer>();
    const walk = async (current: string): Promise<void> => {
      for (const entry of await readdir(current, { withFileTypes: true })) {
        const path = join(current, entry.name);
        if (entry.isDirectory()) {
          await walk(path);
          continue;
        }
        if (!entry.isFile()) continue;
        const key = relative(dir, path).split(sep).join('/');
        if (key === MANIFEST_FILE) continue;
        contents.set(key, await readFile(path));
      }
    };
    await walk(dir);

    return new Bundle(dir, manifest, [...contents.keys()].sort(), contents);
  }

  has(key: string): boolean {
    return this.contents.has(key);
  }

  bytes(key: string): Buffer | undefined {
    return this.contents.get(key);
  }

  text(key: string): string | undefined {
    return this.contents.get(key)?.toString('utf8');
  }

  /** The parsed file, or `undefined` when it is absent; `null` when it is there and not JSON. */
  json<T>(key: string): T | null | undefined {
    const text = this.text(key);
    if (text === undefined) return undefined;
    try {
      return JSON.parse(text) as T;
    } catch {
      return null;
    }
  }

  /** Every file under a directory of the bundle, in sorted order. */
  under(prefix: string): string[] {
    const head = prefix.endsWith('/') ? prefix : `${prefix}/`;
    return this.files.filter((key) => key.startsWith(head));
  }

  /**
   * The nodes whose parts are in this directory.
   *
   * The manifest's `participants` is what the recording host wrote; the spans files are what is
   * actually here. A node named by one and not the other is a finding for step 1, so both are
   * available and nothing guesses.
   */
  get spanNodes(): string[] {
    return this.under('spans')
      .filter((key) => key.endsWith('.otlp.json'))
      .map((key) => key.slice('spans/'.length, -'.otlp.json'.length))
      .sort();
  }

  get participants(): string[] {
    return Array.isArray(this.manifest.participants) ? [...this.manifest.participants].sort() : [];
  }

  /** Organizations with a policy set in the bundle. */
  get policyOrganizations(): string[] {
    const organizations = new Set<string>();
    for (const key of this.under('policies')) {
      const segment = key.slice('policies/'.length).split('/')[0];
      if (segment !== undefined && segment.length > 0) organizations.add(segment);
    }
    return [...organizations].sort();
  }

  /**
   * The generations of one organization's boundary the bundle carries, newest
   * last (ADR-010 §2.2).
   *
   * Generation 0 is `policies/<org>/` and every applied generation is
   * `policies/<org>/g<N>/` beside it, because a session that saw an officer apply
   * a change names two meaning hashes in its receipts and both sets have to be
   * replayable. A bundle from a node that applies nothing carries only the first,
   * which is every bundle before stage 2.
   */
  policyGenerationsOf(organization: string): number[] {
    const head = `${BUNDLE.policySet(organization)}/g`;
    const generations = new Set<number>([0]);
    for (const key of this.under(BUNDLE.policySet(organization))) {
      if (!key.startsWith(head)) continue;
      const value = Number(key.slice(head.length).split('/')[0]);
      if (Number.isInteger(value) && value > 0) generations.add(value);
    }
    return [...generations].sort((left, right) => left - right);
  }

  /**
   * The pinned roots in the bundle, by the opaque name each one is filed under.
   *
   * Opaque on purpose: a pack may pin several roots for one cloud — it has to, during a root
   * rotation — so a name is not a cloud, and which cloud a root belongs to is the officer-signed
   * entry that pins its fingerprint, never the file name.
   */
  get rootNames(): string[] {
    return this.under('trust')
      .filter((key) => key.endsWith('.root.pem'))
      .map((key) => key.slice('trust/'.length, -'.root.pem'.length))
      .sort();
  }

  /** Organizations whose officer-signed trust section travels in the bundle. */
  get trustOrganizations(): string[] {
    return this.under('trust')
      .filter((key) => key.endsWith('.approved-digests.json'))
      .map((key) => key.slice('trust/'.length, -'.approved-digests.json'.length))
      .sort();
  }

  /**
   * The applied trust generations one organization archived, lowest first.
   *
   * A session that saw an apply carries two, because the bundle is append-only
   * and the generation in force moved half-way through it. The loader takes the
   * highest — the trust this organization ended the session verifying against —
   * and holds it to an unbroken chain back to the officer's own section.
   */
  appliedTrustGenerations(organization: string): number[] {
    const prefix = `trust/${organization}.applied-trust-g`;
    return this.under('trust')
      .filter((key) => key.startsWith(prefix) && key.endsWith('.json'))
      .map((key) => Number(key.slice(prefix.length, -'.json'.length)))
      .filter((generation) => Number.isInteger(generation) && generation >= 0)
      .sort((left, right) => left - right);
  }

  /** Exchange hashes, in the hex spelling the bundle names its files with. */
  get requestHashes(): string[] {
    return this.under('requests')
      .filter((key) => key.endsWith('.json'))
      .map((key) => key.slice('requests/'.length, -'.json'.length))
      .sort();
  }

  /**
   * Where this bundle's copy of a node's identity document is.
   *
   * The node's **own** publication where the bundle carries that node's part, and
   * otherwise the **latest** observation of it another part archived (SUP-1424).
   * The own copy wins because it is the document its spans are to be checked
   * against; an observation is evidence about a moment, and in a bundle assembled
   * from every participant there is always the publisher's own beside it. A single
   * node's part — a directory exported from one deployment — carries only
   * observations of its peers, and reading one is how step 3 has always had a
   * peer's document there.
   *
   * Latest by the `issuedAt` the documents themselves carry, not by the digest
   * their names are ordered on: a session that saw a peer redeployed archives one
   * observation per deployment, and the one worth reading is the deployment that
   * was serving last. A document with no readable `issuedAt` sorts before every
   * one that has it, and the name breaks a tie, so the answer is the same on every
   * run over the same directory.
   *
   * Falls back to the own key when there is neither, so a caller reporting "not in
   * the bundle" names the file a reader would look for.
   */
  identityKeyOf(node: string): string {
    const own = BUNDLE.identity(node);
    if (this.text(own) !== undefined) return own;
    let latest: { key: string; issuedAt: number } | undefined;
    for (const key of this.observedIdentities(node)) {
      const document = this.json<{ issuedAt?: unknown }>(key);
      const issuedAt = typeof document?.issuedAt === 'string' ? Date.parse(document.issuedAt) : Number.NaN;
      const at = Number.isNaN(issuedAt) ? Number.NEGATIVE_INFINITY : issuedAt;
      if (latest === undefined || at >= latest.issuedAt) latest = { key, issuedAt: at };
    }
    return latest?.key ?? own;
  }

  /**
   * Every archived **observation** of a node's identity document, in sorted order
   * (SUP-1424).
   *
   * What another node saw that hostname serving, one file per document observed,
   * named by its digest. Several where a session saw the node redeployed, none
   * where nothing observed it — and none, too, in a bundle from before the
   * observations had a name of their own, where the observer wrote the node's own
   * key and {@link BUNDLE.identity} is where it is read from.
   */
  observedIdentities(node: string): string[] {
    const head = `identity/observed/${node}-`;
    return this.files.filter((key) => key.startsWith(head) && key.endsWith('.json')).sort();
  }

  /**
   * Where this bundle's copy of a node's Deployment Evidence is, and the TLS leaf
   * it was fetched over (SUP-1453).
   *
   * `evidence/<node>.bundle.json` where a part carries it — the copy the node that
   * **initiated** to this one pinned — and otherwise the latest of the
   * observations a responder archived of it calling in. A peer that only ever
   * called in during a session has nothing but the second kind, and before
   * SUP-1453 it had neither: a session that stopped before the responder answered
   * read `INCOMPLETE` for a participant whose evidence had been fetched and
   * checked four seconds earlier.
   *
   * The two names are apart for the reason {@link BUNDLE.observedIdentity} is
   * apart from {@link BUNDLE.identity}: a producer re-signs a deployment's
   * evidence every 60 s, so two hosts that fetched one organization minutes apart
   * hold different bytes of the same claim, and under one name the merge of their
   * parts has no answer — `assembleBundle` reports a path published by more than
   * one host with different bytes, and step 1 then fails a session in which
   * nothing went wrong. Named by a digest of the bytes, identical copies merge and
   * different ones sit beside each other, which is what they are.
   *
   * Latest by the `issuedAt` the bundles themselves carry, as
   * {@link Bundle.identityKeyOf} orders documents, so a session that saw the peer
   * redeployed reads the deployment that was serving last and the answer is the
   * same on every run over the same directory. The leaf is taken from the same
   * stem and never resolved on its own: a bundle and a leaf from two different
   * observations would be a pair nothing served.
   *
   * Falls back to the own keys when there is neither, so a caller reporting "not in
   * the bundle" names the file a reader would look for.
   */
  evidenceKeysOf(node: string): { bundle: string; leaf: string } {
    const own = BUNDLE.evidenceBundle(node);
    if (this.text(own) !== undefined) return { bundle: own, leaf: BUNDLE.evidenceTlsLeaf(node) };
    let latest: { stem: string; issuedAt: number } | undefined;
    for (const key of this.observedEvidence(node)) {
      const stem = key.slice(0, -'.bundle.json'.length);
      const archived = this.json<{ issuedAt?: unknown }>(key);
      const issuedAt = typeof archived?.issuedAt === 'string' ? Date.parse(archived.issuedAt) : Number.NaN;
      const at = Number.isNaN(issuedAt) ? Number.NEGATIVE_INFINITY : issuedAt;
      if (latest === undefined || at >= latest.issuedAt) latest = { stem, issuedAt: at };
    }
    if (latest === undefined) return { bundle: own, leaf: BUNDLE.evidenceTlsLeaf(node) };
    return { bundle: `${latest.stem}.bundle.json`, leaf: `${latest.stem}.tls-leaf.pem` };
  }

  /**
   * Every archived **observation** of a node's Deployment Evidence, in sorted
   * order (SUP-1453).
   *
   * What a responder fetched over the channel it pinned for that node calling in,
   * one file per set of bytes observed. None in a bundle from before the
   * observations had a name of their own, where a responder archived nothing at
   * all and {@link BUNDLE.evidenceBundle} is the only copy there ever was.
   */
  observedEvidence(node: string): string[] {
    const head = `evidence/observed/${node}-`;
    return this.files.filter((key) => key.startsWith(head) && key.endsWith('.bundle.json')).sort();
  }

  get tokenJtis(): string[] {
    return this.under('tokens')
      .filter((key) => key.endsWith('.jwt'))
      .map((key) => key.slice('tokens/'.length, -'.jwt'.length))
      .sort();
  }
}

/**
 * The file names of the layout, in one place.
 *
 * `exchangeHash` is spelled hex here and canonically (`sha256/<base64url>`) everywhere else: the
 * canonical framing carries a `/`, which is a directory separator and not a file name. The node
 * writes the same hex spelling it already keys its presented chains by.
 */
export const BUNDLE = {
  spans: (node: string) => `spans/${node}.otlp.json`,
  signatures: (node: string) => `signatures/${node}.jsonl`,
  identity: (node: string) => `identity/${node}.json`,
  /**
   * One node's identity document as **another** node observed it being served
   * (SUP-1424).
   *
   * Apart from {@link BUNDLE.identity}, which a node writes about itself and
   * nobody else writes at all: an observation and the document observed are two
   * claims, and under one name two parts of a merged bundle contest it — which is
   * what a redeployed peer produced on the recording stand. `Bundle.observedIdentities`
   * is how they are read, because how many there are is the session's answer.
   */
  observedIdentity: (node: string, identityHashHex: string) => `identity/observed/${node}-${identityHashHex}.json`,
  evidenceBundle: (node: string) => `evidence/${node}.bundle.json`,
  evidenceTlsLeaf: (node: string) => `evidence/${node}.tls-leaf.pem`,
  /**
   * One node's Deployment Evidence as a **responder** fetched it over the channel
   * it pinned for that node calling in (SUP-1453).
   *
   * Apart from {@link BUNDLE.evidenceBundle} for the reason
   * {@link BUNDLE.observedIdentity} is apart from {@link BUNDLE.identity}, and a
   * sharper one: a producer re-signs a deployment's evidence every 60 s, so two
   * parts that fetched one organization minutes apart carry different bytes of the
   * same claim and under one name neither the merge nor a reader can choose.
   * `Bundle.evidenceKeysOf` is how they are read.
   */
  observedEvidenceBundle: (node: string, bundleHashHex: string) =>
    `evidence/observed/${node}-${bundleHashHex}.bundle.json`,
  observedEvidenceTlsLeaf: (node: string, bundleHashHex: string) =>
    `evidence/observed/${node}-${bundleHashHex}.tls-leaf.pem`,
  root: (name: string) => `trust/${name}.root.pem`,
  rootQuote: (name: string) => `trust/${name}.root-quote.json`,
  approvedDigests: (organization: string) => `trust/${organization}.approved-digests.json`,
  /** One applied trust generation, beside the officer's own section (ADR-010 §4.4). */
  appliedTrust: (organization: string, generation: number) => `trust/${organization}.applied-trust-g${generation}.json`,
  /**
   * The chain of applied trust records, beside the generations it vouches for
   * (ADR-010 §3.3, §4.4a item 1).
   *
   * Its own file rather than rows in {@link BUNDLE.provenance}, because the two
   * chains link over different documents — a boundary record by `policyHash`, a
   * trust record by the hash of a trust section's canonical form — and step 5a
   * walks the boundary's link by link.
   *
   * It is what says a generation was **in force**. The section of generation N
   * travels in {@link BUNDLE.appliedTrust}, and a bundle missing that file with
   * nothing naming the generation reads as a bundle of a deployment that applied
   * nothing, so `verify` would hold the session's digest decisions to the officer
   * pack (SUP-1452).
   */
  trustProvenance: (organization: string) => `trust/${organization}.provenance.json`,
  policySet: (organization: string) => `policies/${organization}`,
  /** The rails configuration a node's model calls were made under (ADR-010 §8.3). */
  guardrails: (organization: string) => `settings/${organization}.guardrails.json`,
  /**
   * The settings a session ran under (ADR-010 §5.2).
   *
   * The model name and the four sampling numbers `docs/local-agent.md` makes its
   * determinism claim about, with the generation they were applied at. Beside the
   * rails configuration and under the same signature discipline: a reader checking
   * "the same criteria lead to the same decision" needs these as much as the Cedar.
   */
  settings: (organization: string) => `settings/${organization}.json`,
  /** One applied generation of a set, beside generation 0 (ADR-010 §2.2). */
  policyGeneration: (organization: string, generation: number) =>
    generation === 0 ? `policies/${organization}` : `policies/${organization}/g${generation}`,
  /** The chain of applied records a bundle carries so it stays self-contained (§3.8). */
  provenance: (organization: string) => `policies/${organization}/provenance.json`,
  request: (exchangeHashHex: string) => `requests/${exchangeHashHex}.json`,
  entities: (organization: string, exchangeHashHex: string) => `entities/${organization}/${exchangeHashHex}.json`,
  /**
   * A `HandshakeProve`, named after the peer it concerns **and** a digest of the proof itself: one
   * peer proves itself once per round and a counter-proposal is a second round, so a name without
   * the digest would keep only the first. `readProofs` reads every `*.prove.jws` under `handshake/`
   * rather than composing a name, because the digest is not a value a reader has.
   */
  proof: (peer: string, jwsDigest12: string) => `handshake/${peer}-${jwsDigest12}.prove.jws`,
  message: (hash: string) => `messages/${hash}.json`,
  token: (jti: string) => `tokens/${jti}.jwt`,
} as const;

/** Whether a path a bundle names stays inside the bundle. */
export function isSafeBundleKey(key: string): boolean {
  if (key.length === 0 || key.startsWith('/') || key.includes('\\') || key.includes('\0')) return false;
  return !key.split('/').some((segment) => segment === '' || segment === '.' || segment === '..');
}

export async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

export function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
