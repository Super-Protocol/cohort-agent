import {
  buildIdentityDocument,
  generateNodeKeys,
  type IdentityDocument,
  type NodeKeys,
} from '@cohort-agent/peer-attestation';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { GATE_CONFIG, type GateConfig } from '../config/gate-config.token.js';

/**
 * This node's keys and the document that publishes them.
 *
 * Both keys are generated here, inside the workload, when the process starts: a key that
 * existed before the deployment did could not be bound to its evidence (ADR-001 item 3). The
 * private halves are non-extractable and never leave this process.
 */
@Injectable()
export class IdentityService implements OnModuleInit {
  #keys: NodeKeys | null = null;
  #document: IdentityDocument | null = null;

  constructor(@Inject(GATE_CONFIG) private readonly config: GateConfig) {}

  async onModuleInit(): Promise<void> {
    this.#keys = await generateNodeKeys();
    this.#document = await buildIdentityDocument({
      hostname: this.config.hostname,
      evidenceDigest: this.config.evidenceDigest,
      spiffeId: this.config.spiffeId,
      keys: this.#keys,
    });
  }

  get keys(): NodeKeys {
    if (!this.#keys) throw new Error('the node keys are not generated yet');
    return this.#keys;
  }

  /** Served at `/.well-known/cohort-agent/identity.json`, unauthenticated. */
  get document(): IdentityDocument {
    if (!this.#document) throw new Error('the identity document is not built yet');
    return this.#document;
  }
}
