import { BoundaryEngine, loadEntityStore, loadPolicySet, verifyPolicySet } from '@cohort-agent/boundary';
import { SPAN } from '@cohort-agent/receipts';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';

import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import { type NodeReceipts, RECEIPTS } from '../receipts/receipts.port.js';

/**
 * The node's own boundary, loaded once at start-up (architecture 4.5).
 *
 * The node refuses to start on a missing or invalid officer signature, on a file
 * manifest that does not describe the files on disk, or on a meaning hash that
 * is not the meaning of the policies it read; and the first receipt it writes is
 * `policy.loaded`. That is the right layering: the platform attests the code, and
 * the code attests its configuration.
 */
@Injectable()
export class BoundaryService implements OnModuleInit {
  #engine: BoundaryEngine | null = null;

  constructor(
    @Inject(NODE_CONFIG) private readonly config: NodeConfig,
    @Inject(RECEIPTS) private readonly receipts: NodeReceipts,
  ) {}

  async onModuleInit(): Promise<void> {
    const { organization, policyDirectory, officer } = this.config;
    const unverified = await loadPolicySet({ organization, directory: policyDirectory });
    const policySet = await verifyPolicySet(unverified, officer);
    this.#engine = new BoundaryEngine(policySet, await loadEntityStore(policyDirectory));

    this.receipts.emit({
      name: SPAN.policyLoaded,
      attributes: {
        'policy.hash': policySet.hash,
        'policy.version': policySet.manifest.version,
        'policy.signer_kid': policySet.signerKid,
        'policy.cedar_lang_version': policySet.cedarLangVersion,
      },
    });
  }

  get engine(): BoundaryEngine {
    if (this.#engine === null) {
      throw new Error('the boundary engine was asked for before the policy set was loaded');
    }
    return this.#engine;
  }
}
