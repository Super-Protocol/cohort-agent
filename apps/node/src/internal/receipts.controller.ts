import { Controller, Get, Header, HttpException, HttpStatus, Inject, Param } from '@nestjs/common';

import { SessionRecorders } from '../receipts/session-recorders.service.js';

/**
 * The session's receipt bundle, for the gate to publish (CTO decision on SUP-1269).
 *
 * On a real deployment the receipt store is an `emptyDir` and a published cluster space's tenant
 * credential grants `pods/log` and nothing that reads a file, so `verify` has no input at all
 * unless the node serves its own part. ADR-006's consequence line already settles that this is
 * publishable: the bundle carries hashes, ranges and public documents, and the one number a Clinic
 * session must not publish — the exact cohort count — is not in a receipt by construction
 * (ADR-006 decision 4).
 *
 * Localhost-only like the rest of `/internal`, because the gate is what faces the network. What is
 * served is only ever a file of one capture of the bundle: the manifest and the bytes its hashes
 * were taken over come from the same `export()`, so a reader cannot be handed a span file that is
 * newer than the manifest it checked it against. A path the capture does not hold is a 404 rather
 * than a filesystem lookup — which is the whole of the path discipline here, because the key has to
 * be in a map the node itself wrote.
 */
@Controller('internal/receipts')
export class ReceiptsController {
  constructor(@Inject(SessionRecorders) private readonly recorders: SessionRecorders) {}

  /**
   * The sessions this node publishes, newest first, so a reader with a hostname
   * needs nothing else (ADR-010 §5.1).
   *
   * **Newest first is load-bearing.** `verify --from <hosts>` with no `--session`
   * takes the first entry of this list (`discoverSession` in `apps/verify`), so the
   * no-argument form resolves to the session that started most recently — which is
   * the one a person who just ran something is asking about. An older session is
   * `verify --from <hosts> --session <id>`, and the console's own verify reader
   * always passes the id.
   *
   * Stopped sessions are listed: one happened, its receipts are signed, and a
   * reader handed its id must be able to fetch it. A store a caller opened and
   * never reached an agreement on is **not** listed, so a peer cannot fill this
   * index with sessions nobody agreed to (`SessionRecorders.published`); it stays
   * fetchable by name. What is also not here is the organization ledger, which is
   * filed beside the session stores and published at its own path for exactly this
   * reason — a ledger in this list would make the no-argument form resolve to it
   * and never to a session (`LedgerService`).
   */
  @Get()
  @Header('cache-control', 'no-store')
  sessions(): { sessions: string[] } {
    return { sessions: this.recorders.published.map((session) => session.sessionId) };
  }

  @Get(':sessionId/*path')
  @Header('cache-control', 'no-store')
  @Header('content-type', 'application/octet-stream')
  async file(@Param('sessionId') sessionId: string, @Param('path') path: string | string[]): Promise<string> {
    // The store named in the path and never another: `forSession` falls back to
    // the bootstrap session for an id this node has not opened, which is the right
    // answer when a receipt is being *filed* and the wrong one when a reader asked
    // for a bundle — it would serve one session's bytes under another's manifest.
    const session = this.recorders.get(sessionId);
    if (session === undefined) {
      throw new HttpException({ status: 'unknown-session' }, HttpStatus.NOT_FOUND);
    }

    const key = (Array.isArray(path) ? path : [path]).join('/');
    const bytes = (await session.bundle.export()).files.get(key);
    if (bytes === undefined) {
      throw new HttpException({ status: 'not-in-manifest' }, HttpStatus.NOT_FOUND);
    }
    return bytes.toString('utf8');
  }
}
