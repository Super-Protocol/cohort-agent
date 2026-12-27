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

  private constructor(answer: (path: string, body: unknown) => unknown) {
    this.#answer = answer;
    this.#server = createServer();
  }

  static async create(
    answer: (path: string, body: unknown) => unknown = () => ({ outcome: 'ADMITTED' }),
  ): Promise<StubNode> {
    const stub = new StubNode(answer);
    await stub.#start();
    return stub;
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
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        const body = raw.length > 0 ? JSON.parse(raw) : null;
        this.requests.push({ path: request.url ?? '', body });
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify(this.#answer(request.url ?? '', body)));
      });
    });
    await new Promise<void>((resolve) => this.#server.listen(0, '127.0.0.1', () => resolve()));
    this.#port = (this.#server.address() as AddressInfo).port;
  }
}
