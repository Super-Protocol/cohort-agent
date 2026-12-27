import { beforeAll, describe, expect, it } from 'vitest';
import type { TrustedRoot } from '../types.js';
import { verifyWorkloadEvidence } from '../verify-workload-evidence.js';
import {
  buildPki,
  buildSiblingLeaf,
  buildSignedNodeEnvelope,
  buildSignedStatement,
  buildWorkloadStatement,
  DEFAULT_SUBJECT,
  type Pki,
  statementHashOf,
} from './fixtures.js';

/**
 * One swarm, one PKI root, two signers under it: the leader signs statements,
 * the node signs request envelopes. That is the real topology — both
 * certificates chain to the same root the Verifier trusts.
 */
async function buildSwarm(): Promise<{ root: TrustedRoot[]; leader: Pki; node: Pki }> {
  const leader = await buildPki('evidence-signer.swarm.local', {
    rootName: 'one-swarm-root',
    intermediateName: 'one-swarm-intermediate',
  });
  // A distinct leaf under the same intermediate: two certificates, one root.
  const node = await buildSiblingLeaf(leader, 'node.swarm.local');
  return { root: [{ name: 'swarm-root', pem: leader.root.pem }], leader, node };
}

describe('verifyWorkloadEvidence', () => {
  let swarm: Awaited<ReturnType<typeof buildSwarm>>;

  beforeAll(async () => {
    swarm = await buildSwarm();
  });

  async function evidence(
    options: {
      statement?: ReturnType<typeof buildWorkloadStatement>;
      envelopeStatementHash?: string;
      podUid?: string;
      subject?: Uint8Array;
    } = {},
  ) {
    const statement = options.statement ?? buildWorkloadStatement();
    const { signedStatement } = await buildSignedStatement({ pki: swarm.leader, statement });
    const node = await buildSignedNodeEnvelope({
      pki: swarm.node,
      statementHash: options.envelopeStatementHash ?? statementHashOf(statement),
      podUid: options.podUid ?? statement.pod.uid,
      subject: options.subject,
    });
    return { signedStatement, signedEnvelope: node.signedEnvelope, request: node.request, statement };
  }

  it('accepts a statement and envelope that are bound to each other and to the request', async () => {
    const { signedStatement, signedEnvelope, request } = await evidence();

    const result = await verifyWorkloadEvidence({
      signedStatement,
      signedEnvelope,
      request,
      trustedRoots: swarm.root,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.statement.cluster_space.locked).toBe(true);
    expect(result.statement.pod_security.enforce).toBe('restricted');
    expect(result.requestEnvelope.pod_uid).toBe(result.statement.pod.uid);
    expect(result.requestBindingChecked).toBe(true);
  });

  it('defeats attester substitution: a locked pod’s statement under another pod’s envelope', async () => {
    // The attack the envelope exists to stop. A requester in an unlocked space
    // obtains a quote over its own subject and attaches the published
    // statement of locked pod X; the node, which authenticated the real
    // caller, signed an envelope naming a different statement.
    const lockedPodStatement = buildWorkloadStatement();
    const { signedStatement } = await buildSignedStatement({
      pki: swarm.leader,
      statement: lockedPodStatement,
    });
    const attackerEnvelope = await buildSignedNodeEnvelope({
      pki: swarm.node,
      statementHash: statementHashOf(buildWorkloadStatement({ pod: { ...lockedPodStatement.pod, uid: 'attacker' } })),
      podUid: 'attacker',
    });

    const result = await verifyWorkloadEvidence({
      signedStatement,
      signedEnvelope: attackerEnvelope.signedEnvelope,
      request: attackerEnvelope.request,
      trustedRoots: swarm.root,
    });

    expect(result).toMatchObject({ ok: false, stage: 'request-binding' });
    if (result.ok) return;
    expect(result.reason).toMatch(/statement_hash/);
  });

  it('rejects an envelope whose pod_uid is not the pod the statement describes', async () => {
    const statement = buildWorkloadStatement();
    const { signedStatement } = await buildSignedStatement({ pki: swarm.leader, statement });
    // Same statement_hash, different pod_uid — only a misbehaving node could
    // produce this, and it is exactly the inconsistency worth refusing.
    const node = await buildSignedNodeEnvelope({
      pki: swarm.node,
      statementHash: statementHashOf(statement),
      podUid: 'a-different-pod',
    });

    const result = await verifyWorkloadEvidence({
      signedStatement,
      signedEnvelope: node.signedEnvelope,
      request: node.request,
      trustedRoots: swarm.root,
    });

    expect(result).toMatchObject({ ok: false, stage: 'request-binding' });
    if (result.ok) return;
    expect(result.reason).toMatch(/pod_uid/);
  });

  it('rejects an envelope bound to a different subject than the request', async () => {
    // Replaying yesterday's envelope against today's CEK.
    const { signedStatement, signedEnvelope, request } = await evidence({ subject: DEFAULT_SUBJECT });

    const result = await verifyWorkloadEvidence({
      signedStatement,
      signedEnvelope,
      request: { ...request, subject: Buffer.from('a different CEKpub').toString('base64url') },
      trustedRoots: swarm.root,
    });

    expect(result).toMatchObject({ ok: false, stage: 'request-binding' });
    if (result.ok) return;
    expect(result.reason).toMatch(/subject_hash/);
  });

  it('rejects an envelope bound to a different target', async () => {
    const { signedStatement, signedEnvelope, request } = await evidence();

    const result = await verifyWorkloadEvidence({
      signedStatement,
      signedEnvelope,
      request: { ...request, target: Buffer.from('https://elsewhere.example/api').toString('base64url') },
      trustedRoots: swarm.root,
    });

    expect(result).toMatchObject({ ok: false, stage: 'request-binding' });
    if (result.ok) return;
    expect(result.reason).toMatch(/target/);
  });

  it('rejects an envelope bound to different freshness', async () => {
    const { signedStatement, signedEnvelope, request } = await evidence();

    const result = await verifyWorkloadEvidence({
      signedStatement,
      signedEnvelope,
      request: { ...request, freshness: Buffer.alloc(32, 9).toString('base64url') },
      trustedRoots: swarm.root,
    });

    expect(result).toMatchObject({ ok: false, stage: 'request-binding' });
    if (result.ok) return;
    expect(result.reason).toMatch(/freshness/);
  });

  it('reports when the request values were not checked', async () => {
    // A caller that omits `request` has not bound the Evidence to its own
    // request; the flag is how a credential issuer notices it still owes that.
    const { signedStatement, signedEnvelope } = await evidence();

    const result = await verifyWorkloadEvidence({ signedStatement, signedEnvelope, trustedRoots: swarm.root });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.requestBindingChecked).toBe(false);
  });

  it('accepts a basic-class statement with a lite-class node envelope', async () => {
    // A swarm's PKI has a `basic` root and a `lite` root; a node holds a
    // certificate under each and the evidence signer is `basic`-class. Insisting
    // on one root would reject a perfectly valid pair whose envelope the node
    // signed with its lite certificate.
    const liteRoot = await buildPki('node.swarm.local', { rootName: 'swarm-lite-root' });
    const statement = buildWorkloadStatement();
    const { signedStatement } = await buildSignedStatement({ pki: swarm.leader, statement });
    const node = await buildSignedNodeEnvelope({
      pki: liteRoot,
      statementHash: statementHashOf(statement),
      podUid: statement.pod.uid,
    });

    const result = await verifyWorkloadEvidence({
      signedStatement,
      signedEnvelope: node.signedEnvelope,
      request: node.request,
      trustedRoots: [...swarm.root, { name: 'swarm-lite', pem: liteRoot.root.pem }],
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.statementRoot.name).toBe('swarm-root');
    expect(result.envelopeRoot.name).toBe('swarm-lite');
  });

  it('refuses an envelope whose root the caller does not trust', async () => {
    // With the same-root check gone, this is what stops an envelope from one
    // cloud vouching for another cloud's statement: the caller scopes
    // `trustedRoots` to one cloud and a foreign root is simply not in it.
    const foreignCloud = await buildPki('node.elsewhere.local', { rootName: 'another-cloud-root' });
    const statement = buildWorkloadStatement();
    const { signedStatement } = await buildSignedStatement({ pki: swarm.leader, statement });
    const node = await buildSignedNodeEnvelope({
      pki: foreignCloud,
      statementHash: statementHashOf(statement),
      podUid: statement.pod.uid,
    });

    const result = await verifyWorkloadEvidence({
      signedStatement,
      signedEnvelope: node.signedEnvelope,
      request: node.request,
      trustedRoots: swarm.root,
    });

    expect(result).toMatchObject({ ok: false, stage: 'untrusted-root' });
  });

  it('surfaces a statement failure before looking at the envelope', async () => {
    const foreign = await buildPki('evidence-signer.swarm.local', { rootName: 'untrusted' });
    const statement = buildWorkloadStatement();
    const { signedStatement } = await buildSignedStatement({ pki: foreign, statement });
    const node = await buildSignedNodeEnvelope({
      pki: swarm.node,
      statementHash: statementHashOf(statement),
      podUid: statement.pod.uid,
    });

    const result = await verifyWorkloadEvidence({
      signedStatement,
      signedEnvelope: node.signedEnvelope,
      trustedRoots: swarm.root,
    });

    expect(result).toMatchObject({ ok: false, stage: 'untrusted-root' });
  });

  it('names both signers, so a policy can tell the leader from the node', async () => {
    const { signedStatement, signedEnvelope, request } = await evidence();

    const result = await verifyWorkloadEvidence({
      signedStatement,
      signedEnvelope,
      request,
      trustedRoots: swarm.root,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.statementSignerKeyId).toMatch(/^sha256\//);
    expect(result.nodeSignerKeyId).toMatch(/^sha256\//);
    expect(result.statementRoot.fingerprint).toMatch(/^sha256\//);
    expect(result.envelopeRoot.fingerprint).toMatch(/^sha256\//);
    // Two different keys under one root — the leader does not sign request
    // bindings and the node does not sign statements.
    expect(result.statementSignerKeyId).not.toBe(result.nodeSignerKeyId);
  });

  it('bounds the age of both objects independently', async () => {
    const stale = buildWorkloadStatement({ issued_at: new Date(Date.now() - 10 * 60_000).toISOString() });
    const { signedStatement, signedEnvelope, request } = await evidence({ statement: stale });

    const result = await verifyWorkloadEvidence({
      signedStatement,
      signedEnvelope,
      request,
      trustedRoots: swarm.root,
      // A statement may be hours old; the request binding may not.
      maxStatementAge: 60_000,
      maxEnvelopeAge: 5 * 60_000,
    });

    expect(result).toMatchObject({ ok: false, stage: 'statement' });
  });
});
