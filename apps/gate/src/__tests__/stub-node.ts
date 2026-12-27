import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * Stands in for `node` on localhost and, more importantly, counts what reached it.
 *
 * "The gate admits nothing before both checks pass" is only testable from here: a BLOCKED
 * caller must leave this server with no requests at all.
 */
export class StubNode {
  readonly requests: { path: string; body: unknown }[] = [];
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

  get url(): string {
    return `http://127.0.0.1:${this.#port}`;
  }

  async close(): Promise<void> {
    this.#server.closeAllConnections();
    await new Promise<void>((resolve) => this.#server.close(() => resolve()));
  }

  async #start(): Promise<void> {
    this.#server = createServer((request, response) => {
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
