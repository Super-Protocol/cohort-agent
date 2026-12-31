/**
 * What a composition root needs from the gate.
 *
 * The gate is an application, not a library; this barrel exists so that the
 * end-to-end suite of `apps/node` can stand a whole node — gate and node, as the
 * two containers of one Pod — up in a single process and drive the real
 * handshake through it (SUP-1243 acceptance).
 */

export { SESSION_HEADER } from './a2a/session.guard.js';
export { AppModule as GateModule } from './app.module.js';
export { type GateConfig, GateConfigError, loadGateConfig } from './config/gate-config.js';
export { GATE_CONFIG } from './config/gate-config.token.js';
export { RECEIPT_SINK as GATE_RECEIPT_SINK, RECEIPTS as GATE_RECEIPTS } from './receipts/receipts.token.js';
export { InboundVerdicts } from './session/inbound-verdicts.service.js';
export { type AdmittedSession, SessionStore } from './session/session.store.js';
export { APPLIED_TRUST_CACHE_MS, AppliedTrustReader } from './trust/applied-trust.service.js';
export { CHANNEL_OPTIONS, type ChannelOptionsFactory } from './trust/channel-options.token.js';
