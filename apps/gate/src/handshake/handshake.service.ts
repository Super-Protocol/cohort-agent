import {
  type AttestationReason,
  type AttestationStage,
  type HandshakeBinding,
  NonceStore,
  PeerVerifier,
  type ReceiptEmitter,
  sha256OfJson,
  type VerifiedPeer,
  verifyHandshakeProof,
} from '@cohort-agent/peer-attestation';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { GATE_CONFIG, type GateConfig } from '../config/gate-config.token.js';
import { NodeClient, type NodeExchangeResponse } from '../node/node-client.service.js';
import { RECEIPTS } from '../receipts/receipts.token.js';
import { SessionStore } from '../session/session.store.js';
import { AppliedTrustReader } from '../trust/applied-trust.service.js';
import type {
  HandshakeHello,
  HandshakeProve,
  HandshakeRefusal,
  HelloResult,
  ProveResult,
} from './handshake.contract.js';

/**
 * The passport chain as it arrived: an array of compact tokens, or nothing.
 *
 * Shape only. A chain of the wrong shape is a chain the node refuses with a `passport.*`
 * receipt, so the gate normalises rather than judges — and an absent one stays absent, which
 * is a refusal the node writes a receipt for too.
 */
function chainOf(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((link): link is string => typeof link === 'string' && link.length > 0);
}

/** The `jti` of the passport the node admitted, for the session it hands back. */
function passportJtiOf(decision: NodeExchangeResponse): string | undefined {
  const passport = decision.passport;
  if (passport === null || typeof passport !== 'object') return undefined;
  const jti = (passport as Record<string, unknown>).jti;
  return typeof jti === 'string' ? jti : undefined;
}

/** What the gate learned while verifying a caller, carried under the nonce's own expiry. */
export interface VerifiedCaller {
  hello: HandshakeHello;
  peer: VerifiedPeer;
}

/**
 * Before this node serves anything (ADR-001 item 2, architecture section 2.4).
 *
 * The gate runs the same outbound check against the caller's own evidence host, requires the
 * caller's identity document to list the key it named, and then requires a signature over a
 * nonce bound to both hostnames and the exchange request. Only then does the request reach
 * `node`. Nothing here evaluates a policy and nothing here can be configured to skip a step.
 */
@Injectable()
export class HandshakeService {
  readonly #logger = new Logger(HandshakeService.name);

  // Every dependency is named explicitly rather than inferred from its type: the tests run the
  // module through vitest, whose esbuild transform does not emit `design:paramtypes`, and a
  // container that resolves differently under test than in the image is not worth the brevity.
  constructor(
    @Inject(PeerVerifier) private readonly verifier: PeerVerifier,
    @Inject(NonceStore) private readonly nonces: NonceStore<VerifiedCaller>,
    @Inject(SessionStore) private readonly sessions: SessionStore,
    @Inject(NodeClient) private readonly node: NodeClient,
    @Inject(RECEIPTS) private readonly receipts: ReceiptEmitter,
    @Inject(GATE_CONFIG) private readonly config: GateConfig,
    @Inject(AppliedTrustReader) private readonly appliedTrust: AppliedTrustReader,
  ) {}

  /**
   * Verifies the caller, then issues a nonce.
   *
   * The sequence diagram lets the nonce travel while the check runs; doing the check first
   * costs one round trip of latency and means a caller that fails attestation never holds a
   * nonce at all, which is one fewer state to reason about and nothing to replay.
   */
  async hello(hello: HandshakeHello): Promise<HelloResult> {
    /* Before the first check, not after it: the trust this verification is run
       against has to be the generation the node has applied, and a hello verified
       against a list the officer narrowed an hour ago is a hello verified against
       nothing (ADR-010 §4.4). A gate that cannot establish what it trusts refuses
       with an ERROR and never with a decision. */
    const unavailable = await this.appliedTrust.refresh();
    if (unavailable !== null) {
      return this.#refuse('ERROR', 'pre-check', 'engine.failure', unavailable, hello.callerHost);
    }

    const verdict = await this.verifier.verifyPeer(hello.callerHost);
    if (verdict.outcome !== 'VERIFIED') {
      return this.#refuse(verdict.outcome, verdict.stage, verdict.reason, verdict.detail, hello.callerHost);
    }

    const listed = verdict.peer.identity.keys.identity.kid;
    if (listed !== hello.callerKeyId) {
      return this.#refuse(
        'BLOCKED',
        'key-binding',
        'key-binding.key-not-listed',
        `${hello.callerHost} publishes identity key ${listed}, not the ${hello.callerKeyId} the caller named`,
        hello.callerHost,
      );
    }

    /* An id one caller is already filing under is not available to another
       (ADR-010 §5.1). Refused at the hello and not at the prove, because nothing
       about it needs the proof: it is a filing hint, the check is against this
       gate's own live sessions, and refusing early costs the caller one round
       trip instead of three. BLOCKED at `pre-check`, which is the stage every
       refusal this gate makes before it has verified anything carries. */
    const heldBy = hello.requesterSessionId === undefined ? null : this.sessions.callerOf(hello.requesterSessionId);
    if (heldBy !== null && heldBy !== hello.callerHost) {
      return this.#refuse(
        'BLOCKED',
        'pre-check',
        'session.in-use',
        `session ${String(hello.requesterSessionId)} is already in use by another caller`,
        hello.callerHost,
      );
    }

    const record = this.nonces.issue({
      callerHost: hello.callerHost,
      callerKeyId: hello.callerKeyId,
      exchangeHash: hello.exchangeHash,
      context: { hello, peer: verdict.peer },
    });

    return {
      outcome: 'CHALLENGED',
      challenge: {
        nonce: record.nonce,
        calleeHost: this.config.hostname,
        expiresAt: new Date(record.expiresAt).toISOString(),
      },
    };
  }

  /** Spends the nonce, checks the proof and the request it covers, then forwards to `node`. */
  async prove(prove: HandshakeProve): Promise<ProveResult> {
    const claim = this.nonces.claim(prove.nonce);
    if (!claim.ok) {
      return this.#refuse(
        'BLOCKED',
        'proof',
        claim.reason === 'expired' ? 'proof.nonce-expired' : 'proof.nonce-unknown',
        'the nonce is not one this gate issued, or it has already been spent',
        '',
      );
    }

    const { hello, peer } = claim.record.context;

    // The request body only now arrives, and it has to be the one the hello announced.
    const exchangeHash = await sha256OfJson(prove.exchangeRequest as never);
    if (exchangeHash !== hello.exchangeHash) {
      return this.#refuse(
        'BLOCKED',
        'proof',
        'proof.binding-mismatch',
        `the exchange request hashes to ${exchangeHash} where the hello announced ${hello.exchangeHash}`,
        hello.callerHost,
      );
    }

    const binding: HandshakeBinding = {
      nonce: prove.nonce,
      calleeHost: this.config.hostname,
      callerHost: hello.callerHost,
      exchangeHash: hello.exchangeHash,
    };
    const proof = await verifyHandshakeProof({
      jws: prove.jws,
      expected: binding,
      identity: peer.identity,
      keyId: hello.callerKeyId,
    });
    if (!proof.ok) {
      return this.#refuse('BLOCKED', proof.stage, proof.reason, proof.detail, hello.callerHost);
    }

    this.receipts.emit({
      name: 'handshake.peer.proof',
      attributes: {
        'peer.hostname': hello.callerHost,
        'peer.identity_key_kid': hello.callerKeyId,
        'exchange.hash': hello.exchangeHash,
        'policy.hash': hello.callerPolicyHash,
      },
    });

    // Both checks passed. Only now does anything reach the node.
    const decision = await this.node.exchange({
      caller: {
        hostname: peer.hostname,
        keyId: hello.callerKeyId,
        evidenceDigest: peer.evidenceDigest,
        identityHash: peer.identityHash,
        tlsFingerprint: peer.tlsFingerprint,
        spiffeId: peer.identity.spiffeId,
        instance: peer.identity.instance,
        // The document itself, as fetched over the pinned channel: the node checks the
        // passport chain against the identity key it lists, so that key travels signed rather
        // than as a field this envelope asserts (ADR-005 item 4).
        identity: peer.identity,
        // And the evidence behind that channel, whole: the node files it under the
        // session the caller named, so an exchange this gate admitted is
        // re-checkable offline even if the node never calls this peer back
        // (SUP-1453).
        evidenceBundleJson: peer.evidenceBundleJson,
        tlsLeafPem: peer.tlsLeafPem,
        policyHash: hello.callerPolicyHash,
        policySigner: hello.callerPolicySigner,
        exchangeHash: hello.exchangeHash,
        proofJws: prove.jws,
        passportChain: chainOf(prove.passportChain),
        // The caller's own session, so the node files this exchange's receipts
        // under it (ADR-010 §5.1). Forwarded and not interpreted: which store a
        // span goes in is the node's answer, as every receipt question is.
        ...(hello.requesterSessionId === undefined ? {} : { requesterSessionId: hello.requesterSessionId }),
      },
      exchangeRequest: prove.exchangeRequest,
    });

    if (decision.outcome === 'ADMITTED') {
      const session = this.sessions.admit({
        callerHost: hello.callerHost,
        callerKeyId: hello.callerKeyId,
        exchangeHash: hello.exchangeHash,
        passportJti: passportJtiOf(decision),
        ...(hello.requesterSessionId === undefined ? {} : { requesterSessionId: hello.requesterSessionId }),
      });
      this.#outcome('ADMITTED', hello.callerHost);
      return { outcome: 'ADMITTED', sessionId: session.id, decision };
    }

    if (decision.outcome === 'DECLINED') {
      this.#outcome('DECLINED', hello.callerHost);
      return { outcome: 'DECLINED', decision };
    }

    // The node refused the caller rather than failing to decide: a passport chain it would not
    // accept (SUP-1247). The gate relays it as BLOCKED with the node's own reason, and admits
    // no session — inventing an `AttestationReason` for a check the gate never ran would put a
    // stage on screen that nothing happened at.
    if (decision.outcome === 'BLOCKED') {
      this.#logger.warn(`BLOCKED ${hello.callerHost}: the node refused the caller's passport`);
      this.receipts.emit({
        name: 'handshake.outcome',
        attributes: { outcome: 'BLOCKED', 'peer.hostname': hello.callerHost },
      });
      return { outcome: 'BLOCKED', decision };
    }

    // An engine or transport failure inside the node is an ERROR, never a decision.
    return this.#refuse(
      'ERROR',
      'pre-check',
      'engine.failure',
      typeof decision.reason === 'string' ? decision.reason : 'the node could not evaluate the request',
      hello.callerHost,
    );
  }

  #refuse(
    outcome: 'BLOCKED' | 'ERROR',
    stage: AttestationStage,
    reason: AttestationReason,
    detail: string,
    callerHost: string,
  ): HandshakeRefusal {
    this.#logger.warn(`${outcome} ${callerHost || '<unknown caller>'}: ${reason} — ${detail}`);
    this.receipts.emit({
      name: 'handshake.outcome',
      attributes: { outcome, stage, reason, 'peer.hostname': callerHost },
    });
    return { outcome, stage, reason, detail };
  }

  /**
   * The outcome span for a decision carries the outcome and the caller; the Cedar diagnostics
   * behind it are the node's to record (`handshake.policy.evaluate`, SUP-1243).
   */
  #outcome(outcome: 'ADMITTED' | 'DECLINED', callerHost: string): void {
    this.receipts.emit({
      name: 'handshake.outcome',
      attributes: { outcome, 'peer.hostname': callerHost },
    });
  }
}
