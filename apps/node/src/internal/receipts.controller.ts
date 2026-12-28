import { Controller, Get, Header, HttpException, HttpStatus, Inject, Param } from '@nestjs/common';

import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import { SessionBundleService } from '../receipts/session-bundle.service.js';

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
  constructor(
    @Inject(NODE_CONFIG) private readonly config: NodeConfig,
    @Inject(SessionBundleService) private readonly bundle: SessionBundleService,
  ) {}

  /** The sessions this node publishes, so a reader with a hostname needs nothing else. */
  @Get()
  @Header('cache-control', 'no-store')
  sessions(): { sessions: string[] } {
    return { sessions: [this.config.sessionId] };
  }

  @Get(':sessionId/*path')
  @Header('cache-control', 'no-store')
  @Header('content-type', 'application/octet-stream')
  async file(@Param('sessionId') sessionId: string, @Param('path') path: string | string[]): Promise<string> {
    if (sessionId !== this.config.sessionId) {
      throw new HttpException({ status: 'unknown-session' }, HttpStatus.NOT_FOUND);
    }

    const key = (Array.isArray(path) ? path : [path]).join('/');
    const bytes = (await this.bundle.export()).files.get(key);
    if (bytes === undefined) {
      throw new HttpException({ status: 'not-in-manifest' }, HttpStatus.NOT_FOUND);
    }
    return bytes.toString('utf8');
  }
}
