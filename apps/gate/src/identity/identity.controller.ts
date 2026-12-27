import type { IdentityDocument } from '@cohort-agent/peer-attestation';
import { Controller, Get, Header, Inject } from '@nestjs/common';
import { GATE_CONFIG, type GateConfig } from '../config/gate-config.token.js';
import { type AgentCard, buildAgentCard } from './agent-card.js';
import { IdentityDocumentService } from './identity-document.service.js';

/**
 * The two documents a caller must be able to read before it trusts anything here.
 *
 * Both are unauthenticated by design and the chart excludes them from any auth proxy: on a
 * stand where the identity path answers with an OAuth redirect — or, as measured on
 * `cohort-dev`, a 403 — a handshake fails in a way that reads as an attestation failure
 * (architecture section 2.4).
 */
@Controller()
export class IdentityController {
  constructor(
    @Inject(IdentityDocumentService) private readonly identity: IdentityDocumentService,
    @Inject(GATE_CONFIG) private readonly config: GateConfig,
  ) {}

  @Get('.well-known/cohort-agent/identity.json')
  @Header('cache-control', 'no-store')
  identityDocument(): Promise<IdentityDocument> {
    return this.identity.document();
  }

  @Get('.well-known/agent-card.json')
  @Header('cache-control', 'no-store')
  agentCard(): AgentCard {
    return buildAgentCard(this.config, '0.1.0');
  }
}
