/**
 * Peer attestation in both directions (ADR-001): the pinned channel built on an
 * undici `Agent`, the `verifyHostname` wrapper, pack-sourced trust (pinned roots
 * and approved digests) and the `pin-root` tool.
 *
 * Owned by SUP-1242. The handshake consumes the verdict this package produces
 * and never performs an attestation check of its own.
 */
export const PACKAGE_NAME = '@cohort-agent/peer-attestation';
