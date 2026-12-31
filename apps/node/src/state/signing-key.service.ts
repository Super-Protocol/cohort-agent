import type { webcrypto } from 'node:crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';
import { CompactSign, calculateJwkThumbprint, exportJWK, importJWK, type JWK } from 'jose';

import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import { SealedState } from './sealed-state.js';

/**
 * The organization signing key — the node's fourth key (ADR-010 §2.1).
 *
 * The identity key and the receipt key are generated per process and die with it
 * (ADR-001 item 3, ADR-006 item 3). This one cannot: it signs the policy set an
 * officer applies through the console, and a set signed by a key that no longer
 * exists is a set nobody can check. So it is generated inside the node on first
 * start, exported **once** into the sealed state, and re-imported
 * non-extractable at every later start. The private half never leaves the
 * process in clear and no endpoint returns it.
 *
 * What binds it to this deployment is the same thing that binds the other two:
 * it is published in `identity.json`, served on the hostname whose TLS leaf is in
 * this deployment's evidence, and observed by a peer over a pinned channel, which
 * records `peer.signing_key_kid` in its own signed span. The node does not attest
 * itself (ADR-009).
 *
 * A node whose pack names no identity provider has **no** signing key. It applies
 * nothing, so a key here would be a published key nothing signs with — and
 * publishing one would suggest this deployment can sign a boundary when its
 * officer deliberately kept that out of band (§7.4).
 */
@Injectable()
export class SigningKeyService {
  readonly #log = new Logger(SigningKeyService.name);
  #key: SigningKey | null = null;
  #retired: RetiredSigningKey[] = [];
  #rotation = 0;
  #opened: Promise<void> | null = null;
  #state: SealedState | null = null;

  constructor(@Inject(NODE_CONFIG) private readonly config: NodeConfig) {}

  /**
   * Load the signing key, or generate it on a first start. Idempotent.
   *
   * A memoised promise rather than an `onModuleInit`, and deliberately so: three
   * services need the key to exist before they run — this one's own start, the
   * ledger's and the state's — and Nest's module-init hooks are not ordered by
   * the dependency graph in a way that is safe to rely on across a `@Global()`
   * module. Every caller awaits this and the work happens once, whoever got there
   * first.
   */
  async ensure(): Promise<void> {
    this.#opened ??= this.#open();
    await this.#opened;
  }

  async #open(): Promise<void> {
    const sealed = this.sealed;
    if (sealed === null) return;

    await sealed.ensure(STATE_VERSION);
    const stored = await sealed.get<StoredKeys>(KEYS_PATH, 0);
    if (stored === undefined) {
      // The exported private JWK is a local, and it is sealed and dropped in the
      // lines below: it is handed to `#persist` rather than kept on the key, so
      // the only private half this process holds afterwards is the
      // non-extractable handle.
      const generated = await generateSigningKey();
      this.#key = generated.key;
      this.#rotation = 0;
      await this.#persist(sealed, generated.privateJwk);
      this.#log.log(`generated the organization signing key ${this.#key.kid} and sealed it into the state volume`);
      return;
    }

    this.#key = await importSigningKey(stored.signing);
    this.#rotation = stored.rotation;
    this.#retired = await Promise.all(
      stored.retired.map(async (entry) => ({
        kid: entry.kid,
        publicJwk: entry.publicJwk,
        retiredAt: entry.retiredAt,
        publicKey: await importVerifyKey(entry.publicJwk, entry.kid),
      })),
    );
    this.#log.log(`loaded the organization signing key ${this.#key.kid} from the state volume`);
  }

  /**
   * The state volume, or `null` on a deployment that has none.
   *
   * Both halves are required and the pack schema already refuses a pack that
   * carries one without the other, so this is the single place the node decides
   * "this deployment applies changes" — and it decides it from the officer's
   * signature over `trust.identityProvider`, never from an environment variable.
   */
  get sealed(): SealedState | null {
    const { identityProvider, stateKey, stateDirectory } = this.config;
    if (identityProvider === null || stateKey === null || stateDirectory === null) return null;
    // One `SealedState`, so the HKDF runs once rather than on every read of this
    // getter — and so there is one object holding the derived key rather than a
    // fresh copy of it per call for the garbage collector to leave lying around.
    this.#state ??= new SealedState(stateDirectory, stateKey);
    return this.#state;
  }

  /** `true` on a deployment that holds applied state. */
  get durable(): boolean {
    return this.#key !== null;
  }

  get key(): SigningKey {
    if (this.#key === null) {
      throw new Error('this deployment has no organization signing key: its pack names no identity provider');
    }
    return this.#key;
  }

  get kid(): string | undefined {
    return this.#key?.kid;
  }

  get retired(): readonly RetiredSigningKey[] {
    return this.#retired;
  }

  /** The public halves `identity.json` publishes (§2.1). */
  get published(): { signing?: { kid: string; publicJwk: JWK }; retiredSigning: { kid: string; publicJwk: JWK }[] } {
    return {
      ...(this.#key === null ? {} : { signing: { kid: this.#key.kid, publicJwk: this.#key.publicJwk } }),
      retiredSigning: this.#retired.map((entry) => ({ kid: entry.kid, publicJwk: entry.publicJwk })),
    };
  }

  /**
   * Sign a document with the key in force, as a detached compact JWS over its
   * canonical form.
   *
   * The same shape the officer's signature over `policy-set.json` has, so a
   * reader needs one verification routine for a set the officer signed and a set
   * the node signed on an officer's authorized request (§2.2).
   */
  async sign(canonical: string, key: SigningKey = this.key): Promise<string> {
    return await new CompactSign(new TextEncoder().encode(canonical))
      .setProtectedHeader({ alg: 'ES256', kid: key.kid, typ: 'JOSE' })
      .sign(key.privateKey);
  }

  /**
   * Generate the successor and counter-sign the succession with both keys
   * (ADR-010 §5.5).
   *
   * The two signatures are made **here** and handed back, because this is the
   * only moment both private halves exist in one process: the retiring key is
   * still the key in force when `sign` is called with it, and after `commit` it is
   * a public half and a retirement timestamp. A caller that signed afterwards
   * would have nothing to sign the old half with.
   *
   * ## The successor is not in force until `commit`
   *
   * This used to retire the old key and seal `keys.json` before returning, and
   * that order made a failure **silent** rather than loud. If the caller's record
   * then failed to land, the volume held a chain every record of which verifies —
   * they were all signed by the old key, which is now in `retired[]`, so
   * `verifierFor` resolves it — and the node started cleanly on a key no
   * succession record introduces, with `identity.json` listing a retirement the
   * chain never made.
   *
   * So the order is inverted: the caller puts the record on the claim and *then*
   * calls `commit`. A failure between the two leaves a record naming a key
   * `keys.json` does not hold, which `#verifyRecord` refuses at the next start —
   * which is the loud failure the rotation is owed. A failure before it leaves the
   * retiring key in force and the chain untouched.
   *
   * Nothing is re-signed and nothing is invalidated. Documents the retired key
   * signed keep verifying — `verifierFor` resolves a `kid` across current and
   * retired keys, `identity.json` publishes the retired public halves, and
   * `verify` reads both lists — so a session bundle written under the old key is
   * as checkable after a rotation as before it. What changes is which key the
   * next document is signed by.
   */
  async rotate(sign: (key: SigningKey) => Promise<string>): Promise<PreparedRotation> {
    const sealed = this.sealed;
    if (sealed === null) {
      throw new Error('this deployment has no organization signing key to rotate: its pack names no identity provider');
    }
    const retiring = this.key;
    const generated = await generateSigningKey();
    if (generated.key.kid === retiring.kid) {
      // Two P-256 keys with one thumbprint is not a thing that happens; said out
      // loud because the whole record is the *difference* between the two ids.
      throw new Error('the generated signing key has the thumbprint of the key it would retire');
    }

    const previousSignature = await sign(retiring);
    const signature = await sign(generated.key);

    return {
      kid: generated.key.kid,
      previousKid: retiring.kid,
      signature,
      previousSignature,
      commit: async () => {
        // The public half and the verify handle only. A retired key verifies what
        // it signed and signs nothing ever again, so the private handle is dropped
        // here rather than carried in a list that outlives every use of it.
        this.#retired = [
          ...this.#retired,
          {
            kid: retiring.kid,
            publicJwk: retiring.publicJwk,
            publicKey: retiring.publicKey,
            retiredAt: new Date().toISOString(),
          },
        ];
        this.#key = generated.key;
        this.#rotation += 1;
        await this.#persist(sealed, generated.privateJwk);
        this.#log.log(`the organization signing key ${retiring.kid} was retired and ${generated.key.kid} is in force`);
      },
    };
  }

  /**
   * Adopt signing keys out of an import as **retired** keys of this node
   * (ADR-010 §3.7).
   *
   * Public halves only, which is all a retired key is: it verifies what it signed
   * and signs nothing ever again, so there is nothing here that could put this
   * node's name on a document it did not apply. What adopting them buys is the
   * one thing an import needs — `verifierFor` resolves the `kid` of every record
   * and every policy set the archive carries, so the documents the source
   * deployment signed keep verifying here, at this start and at every later one.
   *
   * Each key's thumbprint is recomputed against the id it travels under, for the
   * reason {@link importSigningKey} does it: a `kid` is a claim about a JWK, and
   * an archive is a file an officer uploads.
   *
   * A key already held or already retired is skipped rather than refused. An
   * officer who imports the same archive twice is not making a second claim, and
   * the key in force is never demoted by an import — a node that retired its own
   * current key because an archive happened to name it would have signed its last
   * document.
   *
   * Sealed before this returns, so a restart finds what was adopted. The caller
   * rebuilds `identity.json` afterwards, which is what publishes them as
   * `keys.retiredSigning[]`.
   */
  async adoptRetired(keys: readonly { kid: string; publicJwk: JWK; retiredAt?: string }[]): Promise<string[]> {
    const sealed = this.sealed;
    if (sealed === null || this.#key === null) {
      throw new Error('this deployment adopts no signing keys: its pack names no identity provider');
    }

    const adopted: RetiredSigningKey[] = [];
    for (const entry of keys) {
      if (entry.kid === this.#key.kid) continue;
      if (this.#retired.some((held) => held.kid === entry.kid)) continue;
      adopted.push({
        kid: entry.kid,
        publicJwk: entry.publicJwk,
        retiredAt: entry.retiredAt ?? new Date().toISOString(),
        // The thumbprint check is inside `importVerifyKey`, which refuses a JWK
        // that is not the key its id labels.
        publicKey: await importVerifyKey(entry.publicJwk, entry.kid),
      });
    }
    if (adopted.length === 0) return [];

    this.#retired = [...this.#retired, ...adopted];
    // `#persist` re-exports the private half of the key in force, which this
    // process holds only as a non-extractable handle — so the sealed JWK is the
    // one already on the claim, re-sealed verbatim beside the longer retired list.
    await this.#reseal(sealed);
    this.#log.log(`adopted ${adopted.length} signing key(s) as retired: ${adopted.map((key) => key.kid).join(', ')}`);
    return adopted.map((key) => key.kid);
  }

  /** A key by its id, current or retired, for verifying a document it signed. */
  verifierFor(kid: string): webcrypto.CryptoKey | undefined {
    if (this.#key?.kid === kid) return this.#key.publicKey;
    return this.#retired.find((entry) => entry.kid === kid)?.publicKey;
  }

  async #persist(sealed: SealedState, privateJwk: JWK): Promise<void> {
    const key = this.key;
    const stored: StoredKeys = {
      rotation: this.#rotation,
      signing: { kid: key.kid, publicJwk: key.publicJwk, privateJwk },
      retired: this.#retired.map((entry) => ({
        kid: entry.kid,
        publicJwk: entry.publicJwk,
        retiredAt: entry.retiredAt,
      })),
    };
    // Generation 0 as the envelope's AAD: `keys.json` is one slot that is
    // rewritten in place on a rotation, so its replay defence is the path and
    // the rotation counter it carries inside, which the chain's records name.
    await sealed.put(KEYS_PATH, 0, stored);
  }

  /**
   * Re-seal `keys.json` with the retired list this process now holds, keeping the
   * sealed private half exactly as it is.
   *
   * {@link SigningKeyService.#persist} cannot be used for this: it writes the
   * private JWK of the key in force, and after the start that generated it this
   * process holds only a non-extractable handle. So the stored envelope is read,
   * its `signing` half is carried through verbatim, and only `retired` moves —
   * which is the whole of what adopting a key changes.
   *
   * A claim with no `keys.json` is unreachable here: `ensure` has run, so either
   * the key was generated and sealed or this deployment holds no state at all,
   * and the caller refused on the second.
   */
  async #reseal(sealed: SealedState): Promise<void> {
    const stored = await sealed.get<StoredKeys>(KEYS_PATH, 0);
    if (stored === undefined) {
      throw new Error('the signing key is in force and the state volume holds no keys.json to re-seal');
    }
    await sealed.put(KEYS_PATH, 0, {
      ...stored,
      retired: this.#retired.map((entry) => ({
        kid: entry.kid,
        publicJwk: entry.publicJwk,
        retiredAt: entry.retiredAt,
      })),
    } satisfies StoredKeys);
  }
}

export const STATE_VERSION = 'v1';
const KEYS_PATH = `${STATE_VERSION}/keys.json`;

/**
 * The signing key as this process holds it.
 *
 * **No private JWK.** The private half is a non-extractable `CryptoKey` handle and
 * nothing else: the exported JWK exists as a local for the few lines between
 * `generateKey` and `sealed.put` and is then out of scope, so a heap this process
 * leaks, dumps or logs carries no key material. Rotation (§5.5) generates its own
 * key and seals *that* key's JWK at its own generation time, and a retired key is
 * a public half, so nothing ever needs this back.
 */
export interface SigningKey {
  readonly kid: string;
  readonly publicJwk: JWK;
  readonly privateKey: webcrypto.CryptoKey;
  readonly publicKey: webcrypto.CryptoKey;
}

/**
 * A succession that is signed and not yet in force.
 *
 * `commit` is what puts the successor in force and seals it; the caller calls it
 * only after the `key.rotated` record is on the claim — see
 * {@link SigningKeyService.rotate}.
 */
export interface PreparedRotation {
  readonly kid: string;
  readonly previousKid: string;
  /** The successor's signature over the record: possession. */
  readonly signature: string;
  /** The retiring key's signature over the same record: authority to be succeeded. */
  readonly previousSignature: string;
  commit: () => Promise<void>;
}

export interface RetiredSigningKey {
  readonly kid: string;
  readonly publicJwk: JWK;
  readonly retiredAt: string;
  readonly publicKey: webcrypto.CryptoKey;
}

interface StoredKeys {
  rotation: number;
  signing: { kid: string; publicJwk: JWK; privateJwk: JWK };
  retired: { kid: string; publicJwk: JWK; retiredAt: string }[];
}

/**
 * Generate the key, extractable exactly once.
 *
 * The other two node keys are generated non-extractable, which is the stronger
 * rule and the right one for a key that dies with the process. This one has to
 * reach the sealed state, so it is exported here and **re-imported
 * non-extractable** immediately. The exported JWK is returned *beside* the key
 * rather than on it, so the window in which the private half is a value in this
 * process really is the few lines between here and `sealed.put`, inside the TEE;
 * what lands on the volume is inside an AES-256-GCM envelope keyed by a Secret
 * the platform delivers only into the enclave (§3.2).
 */
async function generateSigningKey(): Promise<{ key: SigningKey; privateJwk: JWK }> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const publicJwk = (await exportJWK(pair.publicKey)) as JWK;
  publicJwk.alg = 'ES256';
  publicJwk.use = 'sig';
  const kid = await calculateJwkThumbprint(publicJwk, 'sha256');
  publicJwk.kid = kid;
  const privateJwk = (await exportJWK(pair.privateKey)) as JWK;

  return {
    key: {
      kid,
      publicJwk,
      // Re-imported immediately, so the handle this process signs with is a
      // non-extractable one even on the start that generated the key.
      privateKey: (await importJWK({ ...privateJwk, ext: false }, 'ES256')) as webcrypto.CryptoKey,
      publicKey: (await importJWK({ ...publicJwk, kid: undefined }, 'ES256')) as webcrypto.CryptoKey,
    },
    privateJwk,
  };
}

async function importSigningKey(stored: StoredKeys['signing']): Promise<SigningKey> {
  const thumbprint = await calculateJwkThumbprint(stored.publicJwk, 'sha256');
  if (thumbprint !== stored.kid) {
    throw new Error(
      `the sealed signing key is labelled ${stored.kid} and is the thumbprint of ${thumbprint}; the node will not start on state it cannot read`,
    );
  }
  return {
    kid: stored.kid,
    publicJwk: stored.publicJwk,
    // Imported and not retained: `stored` goes out of scope with this call, so the
    // sealed JWK is in memory for the length of one import and the handle is what
    // is left.
    privateKey: (await importJWK({ ...stored.privateJwk, ext: false }, 'ES256')) as webcrypto.CryptoKey,
    publicKey: await importVerifyKey(stored.publicJwk, stored.kid),
  };
}

async function importVerifyKey(jwk: JWK, kid: string): Promise<webcrypto.CryptoKey> {
  const thumbprint = await calculateJwkThumbprint(jwk, 'sha256');
  if (thumbprint !== kid) {
    throw new Error(`the sealed key ${kid} is not the thumbprint of the key it labels (${thumbprint})`);
  }
  return (await importJWK({ ...jwk, kid: undefined }, 'ES256')) as webcrypto.CryptoKey;
}
