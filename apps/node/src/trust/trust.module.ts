import { PeerVerifier, type PinnedChannelOptions } from '@cohort-agent/peer-attestation';
import { Global, Module } from '@nestjs/common';

import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import { type NodeReceipts, RECEIPTS } from '../receipts/receipts.port.js';

/**
 * How a channel to a peer is opened. Peers are reached on 443 with publicly
 * trusted certificates; the end-to-end suites override this to reach local
 * processes. Nothing it can return weakens a verification step (SUP-1242).
 */
export type ChannelOptionsFactory = (hostname: string) => Partial<PinnedChannelOptions>;
export const CHANNEL_OPTIONS = Symbol('CHANNEL_OPTIONS');

/**
 * The node's outbound trust: one `PeerVerifier` over the roots and approved
 * digests of the signed pack (ADR-001 item 1).
 *
 * It is the node's own instance and not the gate's: the two containers verify
 * in opposite directions and each keeps the pinned channel it opened, which is
 * the whole point of pinning — the connection that was checked is the connection
 * that is used.
 */
@Global()
@Module({
  providers: [
    { provide: CHANNEL_OPTIONS, useFactory: (): ChannelOptionsFactory => () => ({}) },
    {
      provide: PeerVerifier,
      inject: [NODE_CONFIG, RECEIPTS, CHANNEL_OPTIONS],
      useFactory: (config: NodeConfig, receipts: NodeReceipts, channelOptions: ChannelOptionsFactory): PeerVerifier =>
        new PeerVerifier({ trust: config.trust, receipts, channelOptions }),
    },
  ],
  exports: [PeerVerifier, CHANNEL_OPTIONS],
})
export class TrustModule {}
