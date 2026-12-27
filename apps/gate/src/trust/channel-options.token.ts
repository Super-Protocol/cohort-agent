import type { PinnedChannelOptions } from '@cohort-agent/peer-attestation';

/**
 * How a channel to a peer is opened.
 *
 * Production peers answer on 443 with publicly trusted certificates, so the default returns
 * nothing; the e2e tests return the port and CA of a local process. No value it can return
 * disables a verification step — the pin, the roots and the digest come from elsewhere.
 */
export const CHANNEL_OPTIONS = Symbol('CHANNEL_OPTIONS');

export type ChannelOptionsFactory = (hostname: string) => Partial<PinnedChannelOptions>;
