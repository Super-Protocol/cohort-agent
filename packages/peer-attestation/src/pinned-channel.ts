import { createHash } from 'node:crypto';
import { checkServerIdentity as nodeCheckServerIdentity, type PeerCertificate } from 'node:tls';
import { fingerprintsEqual } from '@super-protocol/swarm-attestation';
import { Agent, type Dispatcher, type RequestInit as UndiciRequestInit, fetch as undiciFetch } from 'undici';

export interface PinViolation {
  expected: string;
  observed: string;
  at: string;
}

export class PinViolationError extends Error {
  readonly violation: PinViolation;

  constructor(violation: PinViolation) {
    super(`TLS leaf of this channel changed: pinned ${violation.expected}, the host now serves ${violation.observed}`);
    this.name = 'PinViolationError';
    this.violation = violation;
  }
}

export class ChannelDiscardedError extends Error {
  constructor(hostname: string, why: string) {
    super(`channel to ${hostname} was discarded (${why})`);
    this.name = 'ChannelDiscardedError';
  }
}

export class HostMismatchError extends Error {
  constructor(expected: string, requested: string) {
    super(`channel is pinned to ${expected} and cannot carry a request to ${requested}`);
    this.name = 'HostMismatchError';
  }
}

export interface PinnedChannelOptions {
  /** The evidence hostname. Every request on this channel must address it. */
  hostname: string;
  port?: number;
  connectTimeoutMs?: number;
  headersTimeoutMs?: number;
  bodyTimeoutMs?: number;
  /**
   * Extra roots for the TLS chain. Production peers serve publicly trusted certificates and
   * this stays empty; tests run their own CA.
   */
  tlsCa?: string[];
  /**
   * The address to open the socket to, when it is not what DNS says about `hostname`.
   *
   * For the end-to-end suites, whose peers answer on the loopback interface under names no
   * resolver knows. It changes which address the socket goes to and **nothing else**: the SNI
   * name, the `Host` header and the origin every request must address stay `hostname`, and the
   * TLS leaf, the Deployment Evidence and the identity document are still checked against it.
   * A wrong address therefore fails the handshake rather than passing a wrong peer.
   */
  connectAddress?: string;
}

/**
 * A resolver that answers one address, for `connectAddress`.
 *
 * `net.connect` asks for every address at once when `autoSelectFamily` is on,
 * which it is by default from Node 20, and then expects an array; with the
 * option off it expects a single address. Both shapes are answered here, because
 * which one is asked for depends on a Node default rather than on anything this
 * code chooses.
 */
function fixedLookup(
  address: string,
): (
  hostname: string,
  options: { all?: boolean },
  callback: (error: NodeJS.ErrnoException | null, address: never, family?: number) => void,
) => void {
  return (_hostname, options, callback) => {
    if (options.all === true) {
      callback(null, [{ address, family: 4 }] as never);
      return;
    }
    callback(null, address as never, 4);
  };
}

const DEFAULTS = {
  port: 443,
  connectTimeoutMs: 10_000,
  headersTimeoutMs: 15_000,
  bodyTimeoutMs: 15_000,
};

/**
 * One undici `Agent` per peer, pinned to the TLS leaf observed on its first connection.
 *
 * The point of the channel is that the evidence fetch, the identity fetch and every later A2A
 * request travel over connections proven to terminate at the same certificate. The marketplace
 * gatekeeper fingerprints one socket and fetches the bundle on another, which leaves a window
 * where the server behind the hostname can change between the check and the use; nothing here
 * has that window, because `connect.checkServerIdentity` runs on every socket this agent opens
 * and refuses any leaf other than the first one it saw.
 *
 * It must be an undici `Agent` rather than a `node:https` agent: Node's global `fetch` takes
 * `init.dispatcher` and ignores `agent` (ADR-001 item 1).
 */
export class PinnedChannel {
  readonly hostname: string;
  readonly port: number;
  readonly origin: string;

  readonly #agent: Agent;
  #pin: { fingerprint: string; leafPem: string } | null = null;
  #violation: PinViolation | null = null;
  #closed = false;
  /** Held while the first connection is being made, so only one of them can set the pin. */
  #establishing: Promise<void> | null = null;

  constructor(options: PinnedChannelOptions) {
    const port = options.port ?? DEFAULTS.port;
    this.hostname = options.hostname;
    this.port = port;
    this.origin = `https://${options.hostname}${port === 443 ? '' : `:${port}`}`;
    this.#agent = new Agent({
      connectTimeout: options.connectTimeoutMs ?? DEFAULTS.connectTimeoutMs,
      headersTimeout: options.headersTimeoutMs ?? DEFAULTS.headersTimeoutMs,
      bodyTimeout: options.bodyTimeoutMs ?? DEFAULTS.bodyTimeoutMs,
      connect: {
        servername: options.hostname,
        ca: options.tlsCa,
        ...(options.connectAddress === undefined ? {} : { lookup: fixedLookup(options.connectAddress) }),
        // Runs on every TLS socket the agent opens, including one opened to replace a
        // keep-alive socket the peer closed. Returning an Error aborts the connection.
        checkServerIdentity: (host: string, cert: PeerCertificate) => this.#checkServerIdentity(host, cert),
      },
    });
  }

  /** The leaf this channel is pinned to, or `null` before the first connection. */
  get fingerprint(): string | null {
    return this.#pin?.fingerprint ?? null;
  }

  /** PEM of that leaf — stored in the receipt bundle as `evidence/<node>.tls-leaf.pem`. */
  get leafPem(): string | null {
    return this.#pin?.leafPem ?? null;
  }

  /** Set once a connection presented a different leaf. The channel is dead from that moment. */
  get violation(): PinViolation | null {
    return this.#violation;
  }

  get usable(): boolean {
    return !this.#closed && this.#violation === null;
  }

  get dispatcher(): Dispatcher {
    return this.#agent;
  }

  /**
   * `fetch` over this channel — the verifier's `fetcher` and the A2A client's `fetchImpl`.
   *
   * Redirects are an error rather than something to follow: a 302 to another host would leave
   * the pin behind, and the Agent Card and the well-known documents are served directly.
   */
  readonly fetch: typeof fetch = async (input, init) => {
    const url = resolveUrl(input);
    if (this.#violation) throw new PinViolationError(this.#violation);
    if (this.#closed) throw new ChannelDiscardedError(this.hostname, 'closed');
    if (url.protocol !== 'https:') {
      throw new HostMismatchError(this.origin, url.origin);
    }
    if (url.hostname !== this.hostname || url.port !== (this.port === 443 ? '' : String(this.port))) {
      throw new HostMismatchError(this.origin, url.origin);
    }

    const alreadyPinned = this.#pin !== null;
    const method = (init?.method ?? 'GET').toUpperCase();

    try {
      return await this.#whilePinIsEstablished(() => this.#send(url, init));
    } catch (error) {
      // undici wraps a TLS failure, so the violation this channel recorded is the reliable
      // signal of what happened.
      if (this.#violation) throw new PinViolationError(this.#violation);

      // A keep-alive socket the peer closed while it was idle fails the request that picked it
      // up, before any new socket — and so before `checkServerIdentity` — exists. Retrying a
      // safe request once separates that from a peer that really changed its certificate: the
      // retry opens a fresh socket, which either connects to the same leaf or trips the pin.
      if (alreadyPinned && (method === 'GET' || method === 'HEAD')) {
        try {
          return await this.#whilePinIsEstablished(() => this.#send(url, init));
        } catch (retryError) {
          if (this.#violation) throw new PinViolationError(this.#violation);
          throw retryError;
        }
      }
      throw error;
    }
  };

  /**
   * Lets exactly one request establish the pin.
   *
   * Without this, two requests issued before the channel has a pin open two sockets, and
   * whichever `checkServerIdentity` callback runs first decides what the channel is pinned to —
   * a peer could pick by timing which of two leaves becomes the pin. The second socket would
   * still trip the pin and kill the channel, so nothing unverified ever got through, but which
   * leaf the session binds to would be the peer's choice rather than an observation. Serialising
   * the first connection makes it an observation; everything after it runs concurrently.
   */
  async #whilePinIsEstablished<T>(run: () => Promise<T>): Promise<T> {
    if (this.#pin !== null) return run();

    const inFlight = this.#establishing;
    if (inFlight) {
      await inFlight.catch(() => undefined);
      return run();
    }

    let release: () => void = () => undefined;
    this.#establishing = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      return await run();
    } finally {
      this.#establishing = null;
      release();
    }
  }

  async #send(url: URL, init: RequestInit | undefined): Promise<Response> {
    // undici's own `fetch`, not the global one: both are the same implementation, but the
    // dispatcher then comes from the copy that will honour it, and the types line up
    // (@types/node describes `init.dispatcher` with its own bundled undici-types, which is a
    // different major from the package this Agent comes from).
    const response = await undiciFetch(url, {
      ...(init as UndiciRequestInit),
      redirect: init?.redirect ?? 'error',
      dispatcher: this.#agent,
    });
    return response as unknown as Response;
  }

  /** Releases the sockets. A channel is discarded on a pin failure and the handshake restarts. */
  async close(): Promise<void> {
    this.#closed = true;
    await this.#agent.close().catch(() => this.#agent.destroy());
  }

  #checkServerIdentity(host: string, cert: PeerCertificate): Error | undefined {
    const identityError = nodeCheckServerIdentity(host, cert);
    if (identityError) return identityError;

    const der = cert.raw;
    if (!der || der.length === 0) {
      return new Error(`${host} presented no certificate`);
    }
    const fingerprint = `sha256/${createHash('sha256').update(der).digest('base64url')}`;

    if (this.#pin === null) {
      this.#pin = { fingerprint, leafPem: pemFromDer(der) };
      return undefined;
    }
    if (fingerprintsEqual(this.#pin.fingerprint, fingerprint)) {
      return undefined;
    }

    this.#violation = {
      expected: this.#pin.fingerprint,
      observed: fingerprint,
      at: new Date().toISOString(),
    };
    return new PinViolationError(this.#violation);
  }
}

function resolveUrl(input: Parameters<typeof fetch>[0]): URL {
  if (typeof input === 'string') return new URL(input);
  if (input instanceof URL) return input;
  return new URL(input.url);
}

export function pemFromDer(der: Uint8Array): string {
  const body = Buffer.from(der)
    .toString('base64')
    .replace(/(.{64})/g, '$1\n')
    .trimEnd();
  return `-----BEGIN CERTIFICATE-----\n${body}\n-----END CERTIFICATE-----\n`;
}
