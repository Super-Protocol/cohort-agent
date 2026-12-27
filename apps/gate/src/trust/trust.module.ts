import { readFile } from 'node:fs/promises';
import {
  NonceStore,
  PeerVerifier,
  type ReceiptEmitter,
  RecordingReceiptEmitter,
  TrustStore,
  tapReceipts,
} from '@cohort-agent/peer-attestation';
import { Global, Logger, Module } from '@nestjs/common';
import { type GateConfig, loadGateConfig } from '../config/gate-config.js';
import { GATE_CONFIG } from '../config/gate-config.token.js';
import type { VerifiedCaller } from '../handshake/handshake.service.js';
import { RECEIPT_SINK, RECEIPTS } from '../receipts/receipts.token.js';
import { InboundVerdicts } from '../session/inbound-verdicts.service.js';
import { SessionStore } from '../session/session.store.js';
import { CHANNEL_OPTIONS, type ChannelOptionsFactory } from './channel-options.token.js';

/**
 * Everything the gate needs before it can answer a single request.
 *
 * The pack is read once at startup and a node refuses to start without a valid one (ADR-001
 * item 4): roots and approved digests have no other way in, and there is no provider here that
 * could add one later.
 */
@Global()
@Module({
  providers: [
    {
      provide: GATE_CONFIG,
      useFactory: (): GateConfig => loadGateConfig(),
    },
    {
      provide: TrustStore,
      inject: [GATE_CONFIG],
      useFactory: async (config: GateConfig): Promise<TrustStore> => {
        const raw = JSON.parse(await readFile(config.packFile, 'utf8')) as unknown;
        const store = await TrustStore.load(raw, config.officerKid ? { expectedOfficerKid: config.officerKid } : {});
        Logger.log(
          `organization pack for ${store.organization} loaded, signed by officer ${store.officerKid}`,
          'TrustStore',
        );
        return store;
      },
    },
    InboundVerdicts,
    {
      // Replaced by the signing OpenTelemetry processor when packages/receipts lands
      // (SUP-1244). The span content is already what ADR-006 fixes.
      provide: RECEIPT_SINK,
      useFactory: (): ReceiptEmitter => new RecordingReceiptEmitter(),
    },
    {
      // Whatever the transport, the emitter the gate hands out is tapped: the
      // inbound verdicts the public status page serves are projected from the
      // spans the verification wrote, not recorded a second time by a request
      // handler (SUP-1249).
      provide: RECEIPTS,
      inject: [RECEIPT_SINK, InboundVerdicts],
      useFactory: (sink: ReceiptEmitter, inbound: InboundVerdicts): ReceiptEmitter => tapReceipts(sink, inbound),
    },
    {
      provide: PeerVerifier,
      inject: [TrustStore, RECEIPTS, CHANNEL_OPTIONS],
      useFactory: (trust: TrustStore, receipts: ReceiptEmitter, channelOptions: ChannelOptionsFactory) =>
        new PeerVerifier({ trust, receipts, channelOptions }),
    },
    {
      provide: NonceStore,
      inject: [GATE_CONFIG],
      useFactory: (config: GateConfig) => new NonceStore<VerifiedCaller>({ ttlMs: config.nonceTtlMs }),
    },
    {
      provide: SessionStore,
      inject: [GATE_CONFIG],
      useFactory: (config: GateConfig) => new SessionStore(config.sessionTtlMs),
    },
    {
      // Peers are reached on 443 with publicly trusted certificates; the tests override this
      // to reach local processes. Nothing it can return weakens a verification step.
      provide: CHANNEL_OPTIONS,
      useFactory: () => () => ({}),
    },
  ],
  exports: [
    GATE_CONFIG,
    TrustStore,
    RECEIPTS,
    PeerVerifier,
    NonceStore,
    SessionStore,
    InboundVerdicts,
    CHANNEL_OPTIONS,
  ],
})
export class TrustModule {}
