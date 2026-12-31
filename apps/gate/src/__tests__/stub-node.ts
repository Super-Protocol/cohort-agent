import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * Stands in for `node` on localhost and, more importantly, counts what reached it.
 *
 * "The gate admits nothing before both checks pass" is only testable from here: a BLOCKED
 * caller must leave this server with no requests at all.
 *
 * `requests` therefore counts what a **caller's** request caused to be forwarded.
 * The gate's own housekeeping read of `GET /internal/trust/applied` (ADR-010
 * §4.4) is counted in {@link StubNode.trustReads} instead: the gate asking its own
 * node what this organization trusts is not the gate forwarding anything, and
 * folding it into `requests` would make "nothing reached the node" false for every
 * refusal in this suite.
 */
export class StubNode {
  readonly requests: { path: string; body: unknown }[] = [];
  /** Every read of the applied trust, in order. The gate's own, never a caller's. */
  readonly trustReads: number[] = [];
  /** What `GET /internal/trust/applied` serves. `null` is a node that applies nothing (404). */
  #appliedTrust: unknown = null;
  /** `true` makes that read fail, for the gate's fail-closed path. */
  #trustUnreachable = false;
  #server: Server;
  #port = 0;
  #answer: (path: string, body: unknown) => unknown;
  /** A status code for a path the node refuses to answer normally, e.g. 503. */
  #statusFor: (path: string) => number | undefined;
  /**
   * What `GET /internal/identity` serves. `null` makes the node answer 503, which is what it
   * does before its keys exist.
   */
  #identity: unknown;

  private constructor(
    answer: (path: string, body: unknown) => unknown,
    identity: unknown,
    statusFor: (path: string) => number | undefined,
  ) {
    this.#answer = answer;
    this.#identity = identity;
    this.#statusFor = statusFor;
    this.#server = createServer();
  }

  static async create(
    answer: (path: string, body: unknown) => unknown = () => ({ outcome: 'ADMITTED' }),
    identity: unknown = null,
    statusFor: (path: string) => number | undefined = () => undefined,
  ): Promise<StubNode> {
    const stub = new StubNode(answer, identity, statusFor);
    await stub.#start();
    return stub;
  }

  /** Replaces the published document, as a restart of `node` would. */
  publish(identity: unknown): void {
    this.#identity = identity;
  }

  /** Serve an applied trust generation, as a node whose officer applied one does. */
  applyTrust(document: unknown): void {
    this.#appliedTrust = document;
  }

  /** Answer 503 to the applied-trust read, as a node that is down or busy does. */
  set trustUnreachable(unreachable: boolean) {
    this.#trustUnreachable = unreachable;
  }

  get url(): string {
    return `http://127.0.0.1:${this.#port}`;
  }

  async close(): Promise<void> {
    this.#server.closeAllConnections();
    await new Promise<void>((resolve) => this.#server.close(() => resolve()));
  }

  async #start(): Promise<void> {
    this.#server = createServer((request, response) => {
      if (request.method === 'GET' && request.url === '/internal/trust/applied') {
        this.trustReads.push(Date.now());
        if (this.#trustUnreachable) {
          response.writeHead(503, { 'content-type': 'application/json' }).end(JSON.stringify({ status: 'busy' }));
          return;
        }
        if (this.#appliedTrust === null) {
          response.writeHead(404, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ status: 'no-applied-trust' }));
          return;
        }
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify(this.#appliedTrust));
        return;
      }

      if (request.method === 'GET' && request.url === '/internal/identity') {
        this.requests.push({ path: request.url, body: null });
        if (this.#identity === null) {
          response.writeHead(503, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ error: 'the node has not generated its keys yet' }));
          return;
        }
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify(this.#identity));
        return;
      }

      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        const body = raw.length > 0 ? JSON.parse(raw) : null;
        const path = request.url ?? '';
        this.requests.push({ path, body });
        const status = this.#statusFor(path);
        if (status !== undefined) {
          response.writeHead(status, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ status: 'no-session' }));
          return;
        }
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify(this.#answer(path, body)));
      });
    });
    await new Promise<void>((resolve) => this.#server.listen(0, '127.0.0.1', () => resolve()));
    this.#port = (this.#server.address() as AddressInfo).port;
  }
}
