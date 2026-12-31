import { MANIFEST_FILE } from '@cohort-agent/receipts';
import { Controller, Get, Header, HttpException, HttpStatus, Inject, Param } from '@nestjs/common';

import { LedgerService } from '../state/ledger.service.js';

/**
 * The organization ledger, for the gate to publish at
 * `/.well-known/cohort-agent/ledger/` (ADR-010 §3.8).
 *
 * Served like a session bundle and read like one: `manifest.json` covers every
 * file, `signatures/` covers every span, and `provenance.json` carries the
 * signing-key-signed chain from generation 0. Unauthenticated, because "every
 * change to this boundary is a receipt" is a claim a peer has to be able to
 * check, and publishable because every field in it is a hash, an opaque subject
 * hash, a role or a timestamp — ADR-010 §2.3 keeps names, e-mail addresses and
 * free text out of these receipts for exactly this reason.
 *
 * Filed **beside** the session stores and not under the receipts root: the
 * receipts index at `/.well-known/cohort-agent/receipts/` keeps listing sessions
 * only, because `discoverSession` in `apps/verify` takes its first entry and a
 * ledger in that list would make `verify --from <host>` resolve to the ledger
 * instead of to the newest session.
 *
 * Localhost-only like the rest of `/internal`, and served from one capture of the
 * bundle: the manifest and the bytes its hashes were taken over come from the
 * same export, so a reader cannot be handed a span file newer than the manifest
 * it checked it against.
 */
@Controller('internal/ledger')
export class LedgerController {
  constructor(@Inject(LedgerService) private readonly ledger: LedgerService) {}

  /** The manifest, which is where a reader of a bundle starts. */
  @Get()
  @Header('cache-control', 'no-store')
  @Header('content-type', 'application/json')
  manifest(): Promise<string> {
    return this.#file(MANIFEST_FILE);
  }

  // Not `application/json`: the bundle carries a JSON Lines signature file beside
  // its JSON, and a reader fetches bytes and checks them against the manifest.
  @Get('*path')
  @Header('cache-control', 'no-store')
  @Header('content-type', 'application/octet-stream')
  file(@Param('path') path: string | string[]): Promise<string> {
    return this.#file((Array.isArray(path) ? path : [path]).join('/'));
  }

  async #file(key: string): Promise<string> {
    if (!this.ledger.enabled) {
      // A deployment that applies nothing has no ledger, and that is the answer
      // rather than an empty bundle: "this organization authorizes no change
      // through a provider" is a different claim from "no change has been made".
      throw new HttpException({ status: 'no-ledger' }, HttpStatus.NOT_FOUND);
    }
    const bytes = (await this.ledger.export()).get(key);
    if (bytes === undefined) throw new HttpException({ status: 'not-in-manifest' }, HttpStatus.NOT_FOUND);
    return bytes.toString('utf8');
  }
}
