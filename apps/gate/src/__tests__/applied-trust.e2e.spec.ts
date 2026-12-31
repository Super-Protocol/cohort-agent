import { hexDigest, jcs, type PackTrust, sha256OfText } from '@cohort-agent/peer-attestation';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { SESSION_HEADER } from '../a2a/session.guard.js';
import { SessionStore } from '../session/session.store.js';
import { AppliedTrustReader } from '../trust/applied-trust.service.js';
import { CALLEE_HOST, CLOUD_BUILD, type Harness, harness, helloBody, proveBody } from './harness.js';

/**
 * The gate, kept level with the trust its node applied (ADR-010 §4.4).
 *
 * Four claims, and all four are about the direction the document travels:
 *
 *  1. **It is pulled, before every check.** A version an officer approved through
 *     the console is a version this gate admits at the next hello, with no route
 *     added here and nothing pushed to it.
 *  2. **A revoke closes what it agreed.** The sessions the document names are gone
 *     from the store on the next read, so a revoked peer's own session id stops
 *     opening the door.
 *  3. **It fails closed.** A node this gate cannot read for longer than a session
 *     lives leaves it unable to say what this organization trusts, and it refuses
 *     with an ERROR rather than verifying against a list that may have been
 *     narrowed an hour ago.
 *  4. **The chain is append-only.** An older — possibly wider — document is
 *     refused outright, and so is one that does not canonicalise to the hash it
 *     names.
 */

let open: Harness | null = null;

afterEach(async () => {
  await open?.close();
  open = null;
});

/** The applied trust document, as the node serves it. */
async function document(trust: PackTrust, generation: number, closed: unknown[] = []): Promise<unknown> {
  return {
    version: '1',
    organization: trust.organization,
    generation,
    trust,
    trustHash: await sha256OfText(jcs(trust as never)),
    // The signature travels for `verify` and for the organization's auditor; what
    // this hop checks is the hash, because the two containers are one Pod inside
    // one enclave and the question here is only whether the bytes arrived whole.
    signature: 'a.b.c',
    signerKid: 'signing-key-1',
    records: [],
    closed,
  };
}

/** The whole handshake, as a caller drives it. */
async function handshake(harnessed: Harness): Promise<{ outcome: string; sessionId?: string; reason?: string }> {
  const hello = await request(harnessed.app.getHttpServer())
    .post('/a2a/handshake/hello')
    .send(helloBody(harnessed.caller, harnessed.exchangeHash));
  if (hello.body.outcome !== 'CHALLENGED') return hello.body as { outcome: string; reason?: string };

  const prove = await request(harnessed.app.getHttpServer())
    .post('/a2a/handshake/prove')
    .send(
      await proveBody(harnessed.caller.keys, {
        nonce: hello.body.challenge.nonce as string,
        calleeHost: CALLEE_HOST,
        callerHost: harnessed.caller.hostname,
        exchangeHash: harnessed.exchangeHash,
      }),
    );
  return prove.body as { outcome: string; sessionId?: string };
}

describe('a version the officer approved through the console', () => {
  it('is admitted at the next hello, read off the node rather than pushed to the gate', async () => {
    // The pack approves a digest the caller is not running: BLOCKED at the digest
    // stage, which is the state a patched peer is in before anybody approves it.
    open = await harness({ approvedDigest: 'c'.repeat(64) });
    const blocked = await handshake(open);
    expect(blocked.outcome).toBe('BLOCKED');

    const approved: PackTrust = {
      ...open.trust.trust,
      approvedDigests: [
        {
          hostname: open.caller.hostname,
          cloudBuild: CLOUD_BUILD,
          listingVersion: 'v0.2.0',
          digest: open.caller.evidenceDigestHex,
        },
      ],
    };
    open.node.applyTrust(await document(approved, 1));
    // The gate caches one read for a second; the suite is not asking it to be
    // faster than its own contract.
    await new Promise((resolve) => setTimeout(resolve, 1_100));

    const admitted = await handshake(open);

    expect(admitted.outcome).toBe('ADMITTED');
    expect(open.app.get(AppliedTrustReader).generation).toBe(1);
    expect(open.node.trustReads.length).toBeGreaterThan(1);
  });

  it('reuses one read for a second, rather than asking its node per request', async () => {
    open = await harness();
    const reader = open.app.get(AppliedTrustReader);

    await reader.refresh();
    const after = open.node.trustReads.length;
    await reader.refresh();
    await reader.refresh();

    expect(open.node.trustReads.length).toBe(after);
  });
});

describe('a revoke the node applied', () => {
  it('drops that peer’s sessions on the next read, and its session id stops opening the door', async () => {
    open = await harness();
    const admitted = await handshake(open);
    expect(admitted.outcome).toBe('ADMITTED');
    const sessionId = admitted.sessionId as string;
    expect(open.app.get(SessionStore).find(sessionId)).not.toBeNull();

    const revoked: PackTrust = {
      ...open.trust.trust,
      approvedDigests: [],
      revoked: [open.caller.hostname],
    };
    open.node.applyTrust(
      // Named in the hex spelling an A2A message and an admitted agreement use,
      // which is the spelling the node writes; the gate holds the canonical one
      // and converts (architecture 5.1 keeps both framings).
      await document(revoked, 1, [
        {
          hostname: open.caller.hostname,
          exchangeHash: hexDigest(open.exchangeHash),
          reason: 'approval.revoked',
          sinceGeneration: 1,
        },
      ]),
    );
    await open.app.get(AppliedTrustReader).refresh(Date.now() + 2_000);

    expect(open.app.get(SessionStore).find(sessionId)).toBeNull();
    const response = await request(open.app.getHttpServer())
      .post('/a2a')
      .set(SESSION_HEADER, sessionId)
      .send({ messageType: 'CohortCriteria' });
    expect(response.status).toBe(403);
  });

  it('acts on a closure once, though the document keeps naming it until it ages out', async () => {
    // The node carries a closure for one gate-session lifetime, so the gate reads
    // the same entry once a second for fifteen minutes. A reader that acted on it
    // each time would drop the session the peer opened **after** it was approved
    // back — a revoke that kept revoking.
    open = await harness();
    const reader = open.app.get(AppliedTrustReader);
    const revoked = await handshake(open);
    expect(revoked.outcome).toBe('ADMITTED');

    const closure = [{ hostname: open.caller.hostname, reason: 'approval.revoked', sinceGeneration: 1 }];
    open.node.applyTrust(await document({ ...open.trust.trust, revoked: [open.caller.hostname] }, 1, closure));
    // Each read is past the one before it: the reader reuses one read for a
    // second by contract, and a `now` inside that window is answered from cache.
    await reader.refresh(Date.now() + 2_000);
    expect(open.app.get(SessionStore).find(revoked.sessionId as string)).toBeNull();

    // Approved back, a new session — and the same closure still in the document.
    open.node.applyTrust(await document(open.trust.trust, 2, closure));
    await reader.refresh(Date.now() + 4_000);
    const again = await handshake(open);
    expect(again.outcome).toBe('ADMITTED');
    await reader.refresh(Date.now() + 6_000);

    expect(open.app.get(SessionStore).find(again.sessionId as string)).not.toBeNull();
  });

  it('drops every session of a peer the closure names without an exchange', async () => {
    open = await harness();
    const admitted = await handshake(open);
    const sessionId = admitted.sessionId as string;

    open.node.applyTrust(
      await document({ ...open.trust.trust, approvedDigests: [], revoked: [open.caller.hostname] }, 1, [
        { hostname: open.caller.hostname, reason: 'approval.revoked', sinceGeneration: 1 },
      ]),
    );
    await open.app.get(AppliedTrustReader).refresh(Date.now() + 2_000);

    expect(open.app.get(SessionStore).find(sessionId)).toBeNull();
  });
});

describe('a node this gate cannot read', () => {
  it('keeps the document it has for a session lifetime, and not a moment longer', async () => {
    open = await harness({ sessionTtlMs: 5_000 });
    const reader = open.app.get(AppliedTrustReader);
    const start = Date.now();
    open.node.applyTrust(await document(open.trust.trust, 1));
    expect(await reader.refresh(start)).toBeNull();

    open.node.trustUnreachable = true;
    // Inside the window the last document stands: a node that is busy for a
    // moment is not a node whose trust this gate has lost.
    expect(await reader.refresh(start + 4_000)).toBeNull();
    // Past it there is nothing this gate can honestly say it trusts.
    expect(await reader.refresh(start + 6_000)).toContain('cannot establish what this organization trusts');
  });

  it('refuses the handshake itself with an ERROR, never with a decision', async () => {
    // A gate whose trust may be stale by a whole session lifetime: one successful
    // read, then a node that stops answering. ADR-001 item 5 — a check this node
    // could not run is an ERROR and is never rendered as a decision about the peer.
    open = await harness({ sessionTtlMs: 1 });
    const reader = open.app.get(AppliedTrustReader);
    open.node.applyTrust(await document(open.trust.trust, 1));
    expect(await reader.refresh()).toBeNull();

    open.node.trustUnreachable = true;
    await new Promise((resolve) => setTimeout(resolve, 1_100));

    const refused = await handshake(open);
    expect(refused.outcome).toBe('ERROR');
    expect(refused.reason).toBe('engine.failure');
  });

  it('serves from the mounted pack before the first read, which is the officer’s own list', async () => {
    // The node answers 503 from the start: the gate has never read a generation,
    // so what stands is the pack — generation 0, and never wider than an applied
    // generation. Nothing is admitted without the node either way, because the
    // boundary decision is the node's.
    open = await harness({ sessionTtlMs: 5_000 });
    open.node.trustUnreachable = true;
    const reader = open.app.get(AppliedTrustReader);

    expect(await reader.refresh(Date.now() + 60_000)).toBeNull();
    expect(reader.generation).toBe(0);
  });
});

describe('the document itself', () => {
  it('refuses a generation that goes backwards, because the chain is append-only', async () => {
    open = await harness({ approvedDigest: 'c'.repeat(64) });
    const reader = open.app.get(AppliedTrustReader);
    const wide: PackTrust = {
      ...open.trust.trust,
      approvedDigests: [
        {
          hostname: open.caller.hostname,
          cloudBuild: CLOUD_BUILD,
          listingVersion: 'v0.2.0',
          digest: open.caller.evidenceDigestHex,
        },
      ],
    };
    open.node.applyTrust(await document(wide, 2));
    await reader.refresh(Date.now());
    expect(reader.generation).toBe(2);

    // An older document, which approves more than the one in force. A replay, or a
    // node that lost its claim; either way the gate keeps what it has.
    open.node.applyTrust(
      await document({ ...wide, approvedDigests: [...wide.approvedDigests, ...wide.approvedDigests] }, 1),
    );
    await reader.refresh(Date.now() + 2_000);

    expect(reader.generation).toBe(2);
    expect(open.trust.approvedDigests(open.caller.hostname, CLOUD_BUILD)).toEqual([open.caller.evidenceDigestHex]);
  });

  it('refuses a document that does not canonicalise to the hash it names', async () => {
    open = await harness();
    const reader = open.app.get(AppliedTrustReader);
    const served = (await document(open.trust.trust, 1)) as Record<string, unknown>;
    served.trustHash = `sha256/${'z'.repeat(43)}`;
    open.node.applyTrust(served);

    await reader.refresh(Date.now());

    expect(reader.generation).toBe(0);
  });

  it('keeps the trust in force when the store refuses the section, rather than throwing at a handler', async () => {
    open = await harness();
    const reader = open.app.get(AppliedTrustReader);
    const root = open.trust.trust.roots[0];
    if (root === undefined) throw new Error('the harness pins one root');
    // A root whose recorded fingerprint is not the fingerprint of the certificate
    // beside it: the hash of the document matches, so this is the last check that
    // can still refuse, and it runs inside `TrustStore.replace`.
    open.node.applyTrust(
      await document({ ...open.trust.trust, roots: [{ ...root, fingerprint: `sha256/${'z'.repeat(43)}` }] }, 1),
    );

    // Not a throw: the caller is a request handler, and a 500 is neither the
    // documented ERROR nor the 403 the fail-closed path promises.
    await expect(reader.refresh(Date.now())).resolves.toBeNull();
    expect(reader.generation).toBe(0);
    expect(open.trust.approvedDigests(open.caller.hostname, CLOUD_BUILD)).toEqual([open.caller.evidenceDigestHex]);
  });

  it('refuses a section for another organization', async () => {
    open = await harness();
    const reader = open.app.get(AppliedTrustReader);
    open.node.applyTrust(await document({ ...open.trust.trust, organization: 'lab-a' }, 1));

    await reader.refresh(Date.now());

    expect(reader.generation).toBe(0);
    expect(open.trust.organization).toBe('pharma');
  });

  it('treats a node that applies nothing as current, never as stale', async () => {
    // 404 is "this deployment names no identity provider", which is every
    // deployment before stage 2. A gate that read it as a failed read would start
    // refusing after one session lifetime on a node that has nothing to apply.
    open = await harness({ sessionTtlMs: 5_000 });
    const reader = open.app.get(AppliedTrustReader);
    const start = Date.now();

    expect(await reader.refresh(start)).toBeNull();
    expect(await reader.refresh(start + 60_000)).toBeNull();
    expect(reader.generation).toBe(0);
  });
});
