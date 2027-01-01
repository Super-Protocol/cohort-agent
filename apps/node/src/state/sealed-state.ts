import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

/**
 * The sealed state on the node's `PersistentVolumeClaim` (ADR-010 §3.2).
 *
 * The platform delivers a Secret only into the TEE. A volume is outside it: a
 * host operator can read what is on the claim and can rewrite it. Everything this
 * node writes there is therefore an AES-256-GCM envelope under a key that exists
 * only inside the pack Secret — `HKDF(stateKey, "cohort-agent/state/v1")` — with
 * **the file's own path** as the envelope's additional authenticated data, so an
 * envelope cannot be moved into another slot.
 *
 * Two rules the rest of the node depends on:
 *
 * - **A claim this node cannot open is a refusal to start**, not a degraded mode
 *   and not an empty claim. It is the same rule as a bad pack signature: a
 *   boundary a host can rewrite is not a boundary, and a node that quietly
 *   started from the pack after finding state it could not read would be a node
 *   whose applied history a host operator can erase by corrupting one file.
 * - **An empty claim is a different thing from an unreadable one.** A first
 *   start, a listing version move and a VM boot all leave the claim empty, and
 *   the node rebuilds generation 0 from the pack and says so in
 *   `console.initialised` (§3.6). Only bytes that are there and do not open are
 *   a tamper.
 *
 * ## What this does not defend, said plainly
 *
 * A host operator can **delete** the volume, and the platform itself wipes it on
 * a VM boot (§6) — confidentiality and integrity, never availability.
 *
 * And a host operator can **truncate the chain**: remove the newest
 * `applied/<N>.json`, or restore yesterday's copy of the volume, and the node
 * finds a contiguous chain 0..N-1 in which every envelope opens and every
 * signature and link verifies, and starts on the earlier — wider — boundary.
 * Nothing on the claim records "the head is N" in a way the node could check, and
 * without a trusted monotonic counter outside the volume nothing here can. This
 * is not a hole the envelope closes and it must not read as one: **detection is
 * external** — the published ledger, the `policy.hash` each peer recorded in its
 * own signed span at the last handshake, and the officer's export (ADR-010 §6).
 */

/** The HKDF info string. Versioned, so a future envelope format is a new key. */
const HKDF_INFO = 'cohort-agent/state/v1';
const ENVELOPE_VERSION = 1;
const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;
const TAG_BYTES = 16;
/** The name `put` writes before it renames into place — never part of the state. */
const TEMPORARY = /\.tmp-[0-9a-f]+$/;

export class SealedStateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SealedStateError';
  }
}

/** The envelope as it is written, with nothing in it that is not needed to open it. */
interface Envelope {
  v: number;
  alg: string;
  iv: string;
  ct: string;
  tag: string;
}

/**
 * One organization's state directory, with the key it is sealed under.
 *
 * The key never leaves this object: the `stateKey` of the pack goes in at
 * construction and what comes out is plaintext documents. Nothing here logs a
 * path's contents, and a decryption failure names the path and never the bytes.
 */
export class SealedState {
  readonly #key: Buffer;

  constructor(
    /** The directory the claim is mounted at, e.g. `/var/lib/cohort/state`. */
    readonly root: string,
    /** The pack's `credentials.stateKey`: 32 random bytes, base64. */
    stateKey: string,
  ) {
    const material = Buffer.from(stateKey, 'base64');
    if (material.length !== 32) {
      throw new SealedStateError("the pack's credentials.stateKey is not 32 bytes");
    }
    // A salt-less HKDF: the input is already 32 uniformly random bytes, and a
    // per-deployment salt would have to be stored on the very volume the key
    // protects. The info string is what separates this use from any other.
    this.#key = Buffer.from(hkdfSync('sha256', material, Buffer.alloc(0), Buffer.from(HKDF_INFO, 'utf8'), 32));
  }

  /**
   * Write one sealed document.
   *
   * Through a temporary file and a rename, because a generation half-written by
   * a Pod that was evicted mid-apply is a chain with a hole in it. `rename`
   * inside one directory is atomic on every filesystem the claim can be backed
   * by.
   */
  async put(relativePath: string, generation: number, value: unknown): Promise<void> {
    const target = this.#resolve(relativePath);
    await mkdir(dirname(target), { recursive: true });

    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(ALGORITHM, this.#key, iv, { authTagLength: TAG_BYTES });
    cipher.setAAD(aadOf(relativePath, generation));
    const sealed = Buffer.concat([cipher.update(Buffer.from(JSON.stringify(value), 'utf8')), cipher.final()]);
    const envelope: Envelope = {
      v: ENVELOPE_VERSION,
      alg: ALGORITHM,
      iv: iv.toString('base64'),
      ct: sealed.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
    };

    const temporary = `${target}.tmp-${randomBytes(6).toString('hex')}`;
    await writeFile(temporary, `${JSON.stringify(envelope)}\n`, 'utf8');
    await rename(temporary, target);
  }

  /**
   * Read one sealed document, or `undefined` where the claim does not hold it.
   *
   * `undefined` is "there is nothing here" and is an answer. Anything else —
   * bytes that are not an envelope, an envelope for another path or another
   * generation, a tag that does not check — throws, and the node refuses to
   * start on it.
   */
  async get<T>(relativePath: string, generation: number): Promise<T | undefined> {
    const target = this.#resolve(relativePath);
    let text: string;
    try {
      text = await readFile(target, 'utf8');
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw cause;
    }

    let envelope: Envelope;
    try {
      envelope = JSON.parse(text) as Envelope;
    } catch {
      throw new SealedStateError(`${relativePath} on the state volume is not a sealed envelope`);
    }
    if (envelope.v !== ENVELOPE_VERSION || envelope.alg !== ALGORITHM) {
      throw new SealedStateError(
        `${relativePath} on the state volume is a v${String(envelope.v)} ${String(envelope.alg)} envelope this build cannot open`,
      );
    }

    const iv = Buffer.from(envelope.iv ?? '', 'base64');
    const tag = Buffer.from(envelope.tag ?? '', 'base64');
    if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
      throw new SealedStateError(`${relativePath} on the state volume carries a malformed envelope`);
    }

    let plain: Buffer;
    try {
      const decipher = createDecipheriv(ALGORITHM, this.#key, iv, { authTagLength: TAG_BYTES });
      decipher.setAAD(aadOf(relativePath, generation));
      decipher.setAuthTag(tag);
      plain = Buffer.concat([decipher.update(Buffer.from(envelope.ct ?? '', 'base64')), decipher.final()]);
    } catch {
      // Deliberately one message for every way of failing to open an envelope: a
      // wrong key, a moved file, a replayed generation and a flipped bit are all
      // "this is not the state this deployment wrote", and distinguishing them
      // for a reader of a log would be distinguishing them for whoever wrote it.
      throw new SealedStateError(
        `${relativePath} on the state volume does not open with this deployment's state key — the node will not start on state it cannot read`,
      );
    }

    try {
      return JSON.parse(plain.toString('utf8')) as T;
    } catch {
      throw new SealedStateError(`${relativePath} on the state volume opens to something that is not JSON`);
    }
  }

  /** Whether the claim holds anything at all of this node's layout. */
  async isEmpty(): Promise<boolean> {
    try {
      return (await readdir(this.root)).filter((name) => !name.startsWith('.')).length === 0;
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return true;
      throw cause;
    }
  }

  /**
   * The entries of one directory of the state, or an empty list where it is
   * absent.
   *
   * The half-written files `put` leaves behind are filtered out by the name it
   * actually gives them. A Pod evicted between the `writeFile` and the `rename`
   * leaves `<N>.json.tmp-<hex>` on the claim, and a caller listing a directory of
   * generations must not be handed one: `#load` would read it as a generation
   * whose number does not parse, which is a chain with a hole in it rather than
   * the complete chain that is actually there.
   */
  async list(relativeDirectory: string): Promise<string[]> {
    try {
      return (await readdir(this.#resolve(relativeDirectory))).filter((name) => !TEMPORARY.test(name));
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw cause;
    }
  }

  async ensure(relativeDirectory: string): Promise<void> {
    await mkdir(this.#resolve(relativeDirectory), { recursive: true });
  }

  /**
   * Move one sealed document to another path, re-sealing it there.
   *
   * Re-sealed and not renamed, and that is the price of binding the path into the
   * additional authenticated data: an envelope carries the slot it belongs to, so
   * moving it is writing a new one. Paying it here is what keeps a superseded
   * chain **readable** — a chain the officer re-anchored is still what the node
   * ran, and a volume that kept it as bytes nobody can open would be keeping
   * nothing (§3.4).
   *
   * The generation does not change, because what moved is where the document is
   * filed and not which generation it is.
   */
  async reseal(from: string, to: string, generation: number): Promise<void> {
    const value = await this.get<unknown>(from, generation);
    if (value === undefined) return;
    await this.put(to, generation, value);
    await rm(this.#resolve(from), { force: true });
  }

  /** Remove a directory of the state. Used by the suites and by nothing on the request path. */
  async forget(relativeDirectory: string): Promise<void> {
    await rm(this.#resolve(relativeDirectory), { recursive: true, force: true });
  }

  /**
   * Every path segment is checked rather than normalised.
   *
   * A generation number and an organization name become directory names, and
   * `join` *normalises* `..` instead of refusing it — which is how a path
   * discipline built on path arithmetic lets one through.
   */
  #resolve(relativePath: string): string {
    const segments = relativePath.split('/');
    for (const segment of segments) {
      if (segment === '' || segment === '.' || segment === '..' || basename(segment) !== segment) {
        throw new SealedStateError(`"${relativePath}" is not a path inside the state volume`);
      }
    }
    return join(this.root, ...segments);
  }
}

/**
 * The additional authenticated data: the path, and the generation beside it.
 *
 * **The path is what defends anything here.** It stops an envelope being moved
 * from `applied/3.json` to `applied/4.json`, which is the one relocation a host
 * operator can perform on bytes it cannot read.
 *
 * The generation adds to that in no slot at all, now that the private token
 * stores name theirs (`private/tokens/<N>/<jti>.json`,
 * `private/trust-tokens/<N>/<jti>.json`). They used to be the one exception — the
 * AAD was the only thing binding a token to the generation it authorized — and
 * that made the AAD the only thing *distinguishing* two generations one token
 * authorized, so the second sealed over the first and the archive could not open
 * what it found (SUP-1445). A pairing a store exists to record belongs in the
 * name, where a second entry is a second file. Everywhere else the generation is
 * already in the path (`applied/<N>.json`, `superseded/<stamp>/<N>.json`) or is a
 * constant 0 (`keys.json`, `private/actors.json`), and it is kept here because it
 * costs nothing and because a slot a later version reuses across generations
 * would need it — not because it stops a relocation the path does not already
 * stop. Truncation, which neither binding stops, is in the class comment.
 */
function aadOf(relativePath: string, generation: number): Buffer {
  if (!Number.isInteger(generation) || generation < 0) {
    throw new SealedStateError(`"${String(generation)}" is not a generation number`);
  }
  return Buffer.from(`${relativePath}|${generation}`, 'utf8');
}

/** Constant-time comparison, for the one place a digest is compared on this path. */
export function sameBytes(left: Buffer, right: Buffer): boolean {
  return left.length === right.length && timingSafeEqual(left, right);
}
