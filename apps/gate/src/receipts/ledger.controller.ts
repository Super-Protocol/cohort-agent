import { Controller, Get, Header, HttpException, HttpStatus, Inject, Param } from '@nestjs/common';

import { NodeClient } from '../node/node-client.service.js';
import { relayPath } from './relay-path.js';

/**
 * The organization ledger, served unauthenticated (ADR-010 §3.8).
 *
 * Beside `identity.json`, the Agent Card and the session bundles on the same
 * public surface, and for the same reason: a peer that is asked to believe "every
 * change to this boundary is an applied receipt" has to be able to fetch the
 * receipts. What travels here carries hashes, opaque subject hashes, roles and
 * timestamps, and nothing a person is identified by.
 *
 * The gate adds nothing. The node is the only component that holds the receipt
 * key and the organization signing key, so a gate that re-serialised a file would
 * be a gate that could change a byte of evidence; a 404 from the node — a path its
 * own manifest does not name, or a deployment that publishes no ledger — is a 404
 * here.
 */
@Controller('.well-known/cohort-agent/ledger')
export class LedgerBundleController {
  constructor(@Inject(NodeClient) private readonly node: NodeClient) {}

  @Get()
  @Header('cache-control', 'no-store')
  @Header('content-type', 'application/json')
  manifest(): Promise<unknown> {
    return this.#relay('');
  }

  @Get('*path')
  @Header('cache-control', 'no-store')
  @Header('content-type', 'application/octet-stream')
  file(@Param('path') path: string | string[]): Promise<unknown> {
    return this.#relay(relayPath(path));
  }

  async #relay(path: string | null): Promise<unknown> {
    if (path === null) throw new HttpException({ status: 'not-found' }, HttpStatus.NOT_FOUND);
    const answer = await this.node.ledger(path);
    if (answer === null) throw new HttpException({ status: 'not-found' }, HttpStatus.NOT_FOUND);
    return answer;
  }
}
