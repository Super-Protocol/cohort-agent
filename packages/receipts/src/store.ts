import { constants } from 'node:fs';
import { appendFile, mkdir, open, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join, normalize, sep } from 'node:path';
import type { ReceiptPayload } from './otlp.js';

export class AppendOnlyViolation extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AppendOnlyViolation';
  }
}

/**
 * Raised when a name would put a file outside the store. Separate from
 * {@link AppendOnlyViolation} because it is not an append-only question: the store refuses the
 * path before any append-only rule applies, and a log that says so is easier to act on.
 */
export class InvalidReceiptPath extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidReceiptPath';
  }
}

/**
 * A session id and a node name become directory and file names, so each must be one path segment
 * and nothing else. A session id of `../escaped` would otherwise write a bundle outside the root
 * the caller gave, and a node name is what `spans/<node>.otlp.json` is built from.
 */
function assertPathSegment(label: string, value: string): void {
  if (value.length === 0) {
    throw new InvalidReceiptPath(`${label} is empty`);
  }
  if (value === '.' || value === '..' || basename(value) !== value || value.includes('\\')) {
    throw new InvalidReceiptPath(`${label} must be a single path segment, got ${JSON.stringify(value)}`);
  }
  // biome-ignore lint/suspicious/noControlCharactersInRegex: a NUL truncates a path at the syscall.
  if (/[\u0000]/.test(value)) {
    throw new InvalidReceiptPath(`${label} contains a NUL byte`);
  }
}

export interface ReceiptEntry {
  spanId: string;
  /** Detached compact JWS over JCS of {@link ReceiptEntry.payload}. */
  jws: string;
  payload: ReceiptPayload;
}

/**
 * The node's own receipt store: an append-only journal inside the workload plus the bundle
 * directory in the layout of ADR-006 decision 5.
 *
 * Append-only is the point. A receipt is evidence, so the only operations are "append a receipt"
 * and "put a file that is already final"; putting a path twice with different bytes is an error
 * rather than an overwrite, and nothing here deletes or truncates.
 *
 *   <root>/<session-id>/journal/receipts.jsonl   the workload's log, not part of the bundle
 *   <root>/<session-id>/bundle/...               exactly the bundle layout `verify` expects
 */
export class ReceiptStore {
  readonly sessionId: string;
  readonly node: string;
  readonly sessionDir: string;
  readonly bundleDir: string;
  readonly journalPath: string;

  #closed = false;
  #writes: Promise<unknown> = Promise.resolve();

  private constructor(sessionId: string, node: string, sessionDir: string) {
    this.sessionId = sessionId;
    this.node = node;
    this.sessionDir = sessionDir;
    this.bundleDir = join(sessionDir, 'bundle');
    this.journalPath = join(sessionDir, 'journal', 'receipts.jsonl');
  }

  static async open(root: string, sessionId: string, node: string): Promise<ReceiptStore> {
    assertPathSegment('session id', sessionId);
    assertPathSegment('node name', node);
    const store = new ReceiptStore(sessionId, node, join(root, sessionId));
    await mkdir(dirname(store.journalPath), { recursive: true });
    await mkdir(store.bundleDir, { recursive: true });
    return store;
  }

  /** Serialise writes so that concurrent `onEnd` signing cannot interleave journal lines. */
  #enqueue<T>(work: () => Promise<T>): Promise<T> {
    this.#assertOpen();
    const next = this.#writes.then(work, work);
    this.#writes = next.catch(() => undefined);
    return next;
  }

  #assertOpen(): void {
    if (this.#closed) throw new AppendOnlyViolation('the receipt store is closed');
  }

  appendReceipt(entry: ReceiptEntry): Promise<void> {
    return this.#enqueue(async () => {
      await appendFile(this.journalPath, `${JSON.stringify(entry)}\n`, 'utf8');
    });
  }

  /** A boundary message, keyed by the `message.hash` of its `egress.message` receipt. */
  putMessage(hash: string, payload: unknown): Promise<void> {
    return this.putArtifact(join('messages', `${hash}.json`), `${JSON.stringify(payload)}\n`);
  }

  /**
   * Write a file of the bundle. Re-putting identical bytes is a no-op, which keeps a retried step
   * idempotent; re-putting different bytes is an append-only violation.
   */
  putArtifact(relativePath: string, contents: string | Uint8Array): Promise<void> {
    const target = this.#resolve(relativePath);
    return this.#enqueue(async () => {
      await mkdir(dirname(target), { recursive: true });
      const bytes = typeof contents === 'string' ? Buffer.from(contents, 'utf8') : Buffer.from(contents);
      try {
        const handle = await open(target, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL);
        try {
          await handle.writeFile(bytes);
        } finally {
          await handle.close();
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        const existing = await readFile(target);
        if (!existing.equals(bytes)) {
          throw new AppendOnlyViolation(`${relativePath} is already in the bundle with other bytes`);
        }
      }
    });
  }

  /**
   * Write a file the bundle export derives from the journal. These are the only files that may be
   * replaced: they are regenerated from the append-only journal, which stays the authority, so
   * re-running the export after more receipts arrived cannot lose one. Everything else goes
   * through {@link ReceiptStore.putArtifact}.
   */
  writeDerived(relativePath: string, contents: string): Promise<void> {
    const target = this.#resolve(relativePath);
    return this.#enqueue(async () => {
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, contents, 'utf8');
    });
  }

  async readReceipts(): Promise<ReceiptEntry[]> {
    await this.#writes;
    let text: string;
    try {
      text = await readFile(this.journalPath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    return text
      .split('\n')
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as ReceiptEntry);
  }

  /** Flush pending writes and refuse further ones. */
  async close(): Promise<void> {
    await this.#writes;
    this.#closed = true;
  }

  get closed(): boolean {
    return this.#closed;
  }

  #resolve(relativePath: string): string {
    const normalised = normalize(relativePath);
    if (normalised.startsWith('..') || normalised.startsWith(sep)) {
      throw new InvalidReceiptPath(`${relativePath} is outside the bundle`);
    }
    return join(this.bundleDir, normalised);
  }
}

export async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}
