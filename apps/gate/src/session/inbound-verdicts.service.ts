import { type ObservedPeer, PeerObservations, verdictOf } from '@cohort-agent/peer-attestation';
import type { PeerVerdictView } from '@cohort-agent/schemas';
import { Injectable } from '@nestjs/common';

/**
 * What this gate verified about the callers that reached it.
 *
 * The node keeps the outbound half — the peers it verified before sending
 * anything — and this is the other direction, which the node cannot keep: a
 * caller the gate blocked never reaches it, and that is the point of the
 * refusal. `GET /public/status` merges the two (SUP-1249).
 *
 * It is the same reader as the node's, over the same spans, differing only in the
 * `direction` it labels the result with. Nothing is recorded from a request
 * handler: the verdicts come from the receipts the verification already wrote.
 */
@Injectable()
export class InboundVerdicts extends PeerObservations {
  /** The verdicts, in the shape the dashboard contract publishes them in. */
  get verdicts(): PeerVerdictView[] {
    return this.peers.map((peer) => toVerdict(peer));
  }
}

function toVerdict(peer: ObservedPeer): PeerVerdictView {
  return {
    hostname: peer.hostname,
    direction: 'inbound',
    ...optional('outcome', verdictOf(peer)),
    ...optional('stage', peer.stage),
    ...optional('reason', peer.reason),
    ...optional('tlsFingerprint', peer.tlsFingerprint),
    ...optional('observedDigest', peer.observedDigest),
    ...optional('approvedDigests', peer.approvedDigests),
    ...optional('cloudBuild', peer.cloudBuild),
    ...optional('signerHardwareBound', peer.signerHardwareBound),
    ...optional('bundleIssuedAt', peer.bundleIssuedAt),
    ...optional('evidenceFresh', peer.evidenceFresh),
    ...optional('identityHash', peer.identityHash),
    ...optional('policyHash', peer.policyHash),
    /*
     * A gate keeps no channel: it verified the caller's evidence host over a
     * channel it opened for that check and closed, and what it admitted
     * afterwards is a session, not a connection. The card's "trusted channel"
     * claim is the initiator's to make, which is the node's outbound verdict.
     */
    channelEstablished: false,
    at: peer.at.toISOString(),
  };
}

function optional<K extends string, V>(key: K, value: V | null | undefined): Record<K, V> | Record<string, never> {
  return value === null || value === undefined ? {} : ({ [key]: value } as Record<K, V>);
}
