import { Controller, Get, Header, HttpException, HttpStatus, Inject, Param } from '@nestjs/common';

import { NodeClient } from '../node/node-client.service.js';

/**
 * The session's receipt bundle, served unauthenticated (CTO decision on SUP-1269).
 *
 * `verify` needs an input, and on a real deployment there is nowhere else for one to come from:
 * the receipt store is an `emptyDir` and a published space's tenant credential grants `pods/log`
 * and nothing that reads a file. ADR-006 item 5 already says the session bundle is publishable —
 * hashes, ranges and public documents only — so each node serves its own part here and `verify
 * --from <hosts>` assembles them. The QR code in the last scene points at hostnames.
 *
 * Unauthenticated and excluded from any auth proxy, like `identity.json` and the Agent Card beside
 * it: a sceptic who has to be admitted before they may check the receipts is not a sceptic the
 * claim is addressed to. Nothing about the transport is load-bearing — every file is covered by
 * the manifest, every span by a signature, and `verify` re-checks both.
 */
@Controller('.well-known/cohort-agent/receipts')
export class ReceiptBundleController {
  constructor(@Inject(NodeClient) private readonly node: NodeClient) {}

  @Get()
  @Header('cache-control', 'no-store')
  @Header('content-type', 'application/json')
  sessions(): Promise<unknown> {
    return this.#relay('');
  }

  // Not `application/json`: the bundle carries PEM certificates, a JSON Lines signature file and
  // compact JWTs beside its JSON, and a reader fetches bytes and checks them against the manifest.
  @Get(':sessionId/*path')
  @Header('cache-control', 'no-store')
  @Header('content-type', 'application/octet-stream')
  file(@Param('sessionId') sessionId: string, @Param('path') path: string | string[]): Promise<unknown> {
    const key = (Array.isArray(path) ? path : [path]).join('/');
    return this.#relay(`${encodeURIComponent(sessionId)}/${key.split('/').map(encodeURIComponent).join('/')}`);
  }

  /**
   * Pass the node's answer through unchanged.
   *
   * The gate adds nothing to a bundle: the node is the only component that holds the receipt key,
   * and a gate that re-serialised a file would be a gate that could change one. A 404 from the
   * node — a path its own manifest does not name — is a 404 here.
   */
  async #relay(path: string): Promise<unknown> {
    const answer = await this.node.receiptBundle(path);
    if (answer === null) throw new HttpException({ status: 'not-found' }, HttpStatus.NOT_FOUND);
    return answer;
  }
}
