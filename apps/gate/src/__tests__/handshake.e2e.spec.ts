import { createHash, X509Certificate } from 'node:crypto';

import { NonceStore, verifyIdentityDocument } from '@cohort-agent/peer-attestation';
import { TOKEN_SIGNER } from '@cohort-agent/peer-attestation/testing';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { CALLEE_HOST, EXCHANGE_REQUEST, type Harness, harness, helloBody, proveBody } from './harness.js';

let current: Harness | null = null;

afterEach(async () => {
  await current?.close();
  current = null;
});

async function given(options: Parameters<typeof harness>[0] = {}): Promise<Harness> {
  current = await harness(options);
  return current;
}

describe('the discovery documents are served unauthenticated', () => {
  it('serves an identity document that verifies on its own terms', async () => {
    const { app } = await given();
    const response = await request(app.getHttpServer()).get('/.well-known/cohort-agent/identity.json').expect(200);

    expect(response.body).toMatchObject({ version: '1', hostname: CALLEE_HOST });
    const checked = await verifyIdentityDocument({ raw: response.body });
    expect(checked.ok).toBe(true);
    expect(response.body.keys.identity.jwk.d).toBeUndefined();
    expect(response.body.keys.receipt.jwk.d).toBeUndefined();
  });

  it('publishes exactly the document `node` signed, and holds no keys of its own', async () => {
    const { app, node, nodeIdentity } = await given();
    const response = await request(app.getHttpServer()).get('/.well-known/cohort-agent/identity.json').expect(200);

    // Byte-for-byte: the signature covers the canonical body, so anything the gate rewrote
    // would fail the peer's check. The keys are generated in `node` and are non-extractable,
    // which is why they cannot be here.
    expect(response.body).toEqual(JSON.parse(JSON.stringify(nodeIdentity)));
    expect(node.requests.filter((entry) => entry.path === '/internal/identity').length).toBeGreaterThan(0);
  });

  it('serves no document at all while `node` has published none', async () => {
    const { app } = await given({ withoutNodeIdentity: true });
    // Inventing one, or serving a stale one, would have a peer pin keys this deployment cannot
    // sign with — worse than answering nothing.
    await request(app.getHttpServer()).get('/.well-known/cohort-agent/identity.json').expect(503);
  });

  it('serves an Agent Card that advertises JSON-RPC over HTTPS and nothing else', async () => {
    const { app } = await given();
    const response = await request(app.getHttpServer()).get('/.well-known/agent-card.json').expect(200);
    expect(response.body).toMatchObject({ preferredTransport: 'JSONRPC', url: `https://${CALLEE_HOST}/a2a` });
    expect(response.body.additionalInterfaces).toBeUndefined();
  });
});

describe('a caller whose evidence verifies and who proves possession is admitted', () => {
  it('admits it, and only then does anything reach the node', async () => {
    const { app, caller, node, exchangeHash } = await given();

    const hello = await request(app.getHttpServer())
      .post('/a2a/handshake/hello')
      .send(helloBody(caller, exchangeHash))
      .expect(200);
    expect(hello.body.outcome).toBe('CHALLENGED');
    expect(node.requests).toHaveLength(0);

    const prove = await request(app.getHttpServer())
      .post('/a2a/handshake/prove')
      .send(
        await proveBody(caller.keys, {
          nonce: hello.body.challenge.nonce,
          calleeHost: CALLEE_HOST,
          callerHost: caller.hostname,
          exchangeHash,
        }),
      )
      .expect(200);

    expect(prove.body).toMatchObject({ outcome: 'ADMITTED' });
    expect(prove.body.sessionId).toBeTypeOf('string');
    expect(node.requests).toHaveLength(1);
    expect(node.requests[0]?.path).toBe('/internal/exchange');
    expect(node.requests[0]?.body).toMatchObject({
      caller: { hostname: caller.hostname, evidenceDigest: caller.evidenceDigestHex, exchangeHash },
      exchangeRequest: EXCHANGE_REQUEST,
    });
  });

  it("forwards the caller's passport chain and identity document without reading either", async () => {
    // The gate attests; what a passport scope permits is the node's question and the
    // `passport.*` receipts belong where that check happens (ADR-005, SUP-1247). So the gate
    // carries the chain verbatim and adds the document it fetched over the pinned channel,
    // which is where the node gets the key to verify the chain's last link against.
    const { app, caller, node, exchangeHash } = await given();
    const chain = ['a.root.token', 'a.child.token'];

    const hello = await request(app.getHttpServer()).post('/a2a/handshake/hello').send(helloBody(caller, exchangeHash));
    await request(app.getHttpServer())
      .post('/a2a/handshake/prove')
      .send({
        ...(await proveBody(caller.keys, {
          nonce: hello.body.challenge.nonce,
          calleeHost: CALLEE_HOST,
          callerHost: caller.hostname,
          exchangeHash,
        })),
        passportChain: chain,
      })
      .expect(200);

    const forwarded = node.requests.find((entry) => entry.path === '/internal/exchange')?.body as {
      caller: { passportChain: string[]; identity: { spiffeId: string }; instance: string };
    };
    expect(forwarded.caller.passportChain).toEqual(chain);
    expect(forwarded.caller.identity.spiffeId).toBe(
      `spiffe://${caller.hostname}/cohort-agent/node/${caller.evidenceDigestHex.slice(0, 12)}`,
    );
    expect(forwarded.caller.instance).toBe('i-01');
  });

  it("forwards the caller's evidence bundle and pinned leaf, not only the digest it checked", async () => {
    // The node archives these two into the session bundle the moment an inbound
    // verdict is reached, so a caller it never calls back is still re-checkable
    // offline (SUP-1453). A gate that forwarded `evidenceDigest` alone left the
    // node nothing to archive and `verify --from` read the session INCOMPLETE.
    const { app, caller, node, exchangeHash } = await given();
    const hello = await request(app.getHttpServer()).post('/a2a/handshake/hello').send(helloBody(caller, exchangeHash));
    await request(app.getHttpServer())
      .post('/a2a/handshake/prove')
      .send(
        await proveBody(caller.keys, {
          nonce: hello.body.challenge.nonce,
          calleeHost: CALLEE_HOST,
          callerHost: caller.hostname,
          exchangeHash,
        }),
      )
      .expect(200);

    const forwarded = node.requests.find((entry) => entry.path === '/internal/exchange')?.body as {
      caller: { evidenceBundleJson: string; tlsLeafPem: string; tlsFingerprint: string };
    };
    // The bundle the host actually served, whole: what `verify` re-checks is the
    // JWS inside it, so a summary would leave nothing to re-check.
    expect(JSON.parse(forwarded.caller.evidenceBundleJson)).toEqual(JSON.parse(JSON.stringify(caller.bundle)));
    // And the leaf the channel it came over was pinned to, which is the very
    // fingerprint the gate summarised into the envelope beside it.
    const leaf = new X509Certificate(forwarded.caller.tlsLeafPem);
    expect(`sha256/${createHash('sha256').update(leaf.raw).digest('base64url')}`).toBe(forwarded.caller.tlsFingerprint);
  });

  it('forwards no chain at all when the caller presented none, rather than inventing one', async () => {
    // An absent passport is a refusal the node writes a receipt for; a gate that filled in a
    // plausible chain would make that refusal impossible to reach.
    const { app, caller, node, exchangeHash } = await given();
    const hello = await request(app.getHttpServer()).post('/a2a/handshake/hello').send(helloBody(caller, exchangeHash));
    await request(app.getHttpServer())
      .post('/a2a/handshake/prove')
      .send(
        await proveBody(caller.keys, {
          nonce: hello.body.challenge.nonce,
          calleeHost: CALLEE_HOST,
          callerHost: caller.hostname,
          exchangeHash,
        }),
      )
      .expect(200);

    const forwarded = node.requests.find((entry) => entry.path === '/internal/exchange')?.body as {
      caller: { passportChain: string[] };
    };
    expect(forwarded.caller.passportChain).toEqual([]);
  });

  it('relays a node that refused the caller as BLOCKED, and admits no session', async () => {
    // A passport chain the node would not accept. The gate has no `AttestationReason` for a
    // check it did not run, so it relays the node's own decision under its own BLOCKED.
    const { app, caller, exchangeHash } = await given({
      nodeAnswer: () => ({
        outcome: 'BLOCKED',
        stage: 'passport.narrowing',
        reason: 'passport.scope-widened: k-ceiling-falls',
      }),
    });
    const hello = await request(app.getHttpServer()).post('/a2a/handshake/hello').send(helloBody(caller, exchangeHash));
    const prove = await request(app.getHttpServer())
      .post('/a2a/handshake/prove')
      .send(
        await proveBody(caller.keys, {
          nonce: hello.body.challenge.nonce,
          calleeHost: CALLEE_HOST,
          callerHost: caller.hostname,
          exchangeHash,
        }),
      )
      .expect(403);

    expect(prove.body.outcome).toBe('BLOCKED');
    expect(prove.body.decision).toMatchObject({ stage: 'passport.narrowing' });
    expect(prove.body.sessionId).toBeUndefined();
  });

  it('carries the session on later A2A requests, and refuses one without it', async () => {
    const { app, caller, node, exchangeHash } = await given();
    const hello = await request(app.getHttpServer()).post('/a2a/handshake/hello').send(helloBody(caller, exchangeHash));
    const prove = await request(app.getHttpServer())
      .post('/a2a/handshake/prove')
      .send(
        await proveBody(caller.keys, {
          nonce: hello.body.challenge.nonce,
          calleeHost: CALLEE_HOST,
          callerHost: caller.hostname,
          exchangeHash,
        }),
      );

    await request(app.getHttpServer()).post('/a2a').send({ jsonrpc: '2.0', method: 'message/send' }).expect(403);
    expect(node.requests.filter((entry) => entry.path === '/internal/a2a')).toHaveLength(0);

    await request(app.getHttpServer())
      .post('/a2a')
      .set('x-cohort-session', prove.body.sessionId)
      .send({ jsonrpc: '2.0', method: 'message/send' })
      .expect(200);
    expect(node.requests.filter((entry) => entry.path === '/internal/a2a')).toHaveLength(1);
  });
});

describe('a caller that fails attestation is BLOCKED and nothing reaches the node', () => {
  it('refuses evidence that is past the freshness window', async () => {
    const { app, caller, node, exchangeHash } = await given({
      peerOptions: { issuedAt: new Date(Date.now() - 10 * 60_000) },
    });
    const response = await request(app.getHttpServer())
      .post('/a2a/handshake/hello')
      .send(helloBody(caller, exchangeHash))
      .expect(403);

    expect(response.body).toMatchObject({ outcome: 'BLOCKED', stage: 'evidence', reason: 'evidence.stale' });
    expect(response.body.nonce).toBeUndefined();
    expect(node.requests).toHaveLength(0);
  });

  it('refuses a digest this organization has not approved', async () => {
    const { app, caller, node, exchangeHash } = await given({ approvedDigest: 'e'.repeat(64) });
    const response = await request(app.getHttpServer())
      .post('/a2a/handshake/hello')
      .send(helloBody(caller, exchangeHash))
      .expect(403);

    expect(response.body).toMatchObject({ outcome: 'BLOCKED', stage: 'digest', reason: 'digest.not-approved' });
    expect(node.requests).toHaveLength(0);
  });

  it('refuses an evidence signer that is not bound to measured hardware', async () => {
    const { app, caller, node, exchangeHash } = await given({ peerOptions: { signerChallenge: TOKEN_SIGNER } });
    const response = await request(app.getHttpServer())
      .post('/a2a/handshake/hello')
      .send(helloBody(caller, exchangeHash))
      .expect(403);

    expect(response.body).toMatchObject({ reason: 'evidence.signer-not-hardware-bound' });
    expect(node.requests).toHaveLength(0);
  });

  it('refuses a caller that names a key its identity document does not publish', async () => {
    const { app, caller, node, exchangeHash } = await given();
    const response = await request(app.getHttpServer())
      .post('/a2a/handshake/hello')
      .send(helloBody(caller, exchangeHash, { callerKeyId: 'someone-elses-key' }))
      .expect(403);

    expect(response.body).toMatchObject({ stage: 'key-binding', reason: 'key-binding.key-not-listed' });
    expect(node.requests).toHaveLength(0);
  });

  it('refuses a caller whose TLS leaf changed since the evidence was published', async () => {
    const { app, caller, node, exchangeHash } = await given();
    await caller.rotateLeaf();

    const response = await request(app.getHttpServer())
      .post('/a2a/handshake/hello')
      .send(helloBody(caller, exchangeHash))
      .expect(403);

    expect(response.body.outcome).toBe('BLOCKED');
    expect(response.body.reason).toBe('evidence.tls-fingerprint');
    expect(node.requests).toHaveLength(0);
  });

  it('answers a second hello inside the verdict window from the verdict it already reached', async () => {
    // The 30-second verdict cache is deliberate (ADR-001 item 1). A certificate that rotates
    // inside that window does not retroactively block a caller here, and it does not need to:
    // the window only covers the attestation verdict, admission still needs a proof of
    // possession of the key the caller's identity document lists, and any request this node
    // sends back travels over the pinned channel, which the rotation has already killed.
    // The verdict expiring and the pin then failing is `blocks when the leaf changes under a
    // live channel` in the package's own tests, where the clock can be moved.
    const { app, caller, node, exchangeHash } = await given();
    const first = await request(app.getHttpServer())
      .post('/a2a/handshake/hello')
      .send(helloBody(caller, exchangeHash))
      .expect(200);
    expect(first.body.outcome).toBe('CHALLENGED');

    await caller.rotateLeaf();

    const second = await request(app.getHttpServer())
      .post('/a2a/handshake/hello')
      .send(helloBody(caller, exchangeHash))
      .expect(200);
    expect(second.body.outcome).toBe('CHALLENGED');
    expect(node.requests).toHaveLength(0);
  });
});

describe('a proof that does not hold leaves the node untouched', () => {
  async function challenge(given: Harness): Promise<string> {
    const hello = await request(given.app.getHttpServer())
      .post('/a2a/handshake/hello')
      .send(helloBody(given.caller, given.exchangeHash))
      .expect(200);
    return hello.body.challenge.nonce as string;
  }

  it('refuses a nonce that was already spent', async () => {
    const harnessed = await given();
    const { app, caller, node, exchangeHash } = harnessed;
    const nonce = await challenge(harnessed);
    const body = await proveBody(caller.keys, {
      nonce,
      calleeHost: CALLEE_HOST,
      callerHost: caller.hostname,
      exchangeHash,
    });

    await request(app.getHttpServer()).post('/a2a/handshake/prove').send(body).expect(200);
    const replay = await request(app.getHttpServer()).post('/a2a/handshake/prove').send(body).expect(403);

    expect(replay.body).toMatchObject({ reason: 'proof.nonce-unknown' });
    expect(node.requests).toHaveLength(1);
  });

  it('refuses a request body that is not the one the hello announced', async () => {
    const harnessed = await given();
    const { app, caller, node, exchangeHash } = harnessed;
    const nonce = await challenge(harnessed);

    const response = await request(app.getHttpServer())
      .post('/a2a/handshake/prove')
      .send(
        await proveBody(
          caller.keys,
          { nonce, calleeHost: CALLEE_HOST, callerHost: caller.hostname, exchangeHash },
          { ...EXCHANGE_REQUEST, context: { ...EXCHANGE_REQUEST.context, minSampleSize: 1 } },
        ),
      )
      .expect(403);

    expect(response.body).toMatchObject({ stage: 'proof', reason: 'proof.binding-mismatch' });
    expect(node.requests).toHaveLength(0);
  });

  it('refuses a proof bound to another callee', async () => {
    const harnessed = await given();
    const { app, caller, node, exchangeHash } = harnessed;
    const nonce = await challenge(harnessed);

    const response = await request(app.getHttpServer())
      .post('/a2a/handshake/prove')
      .send(
        await proveBody(caller.keys, {
          nonce,
          calleeHost: 'lab-b.conf-apps.superprotocol.dev',
          callerHost: caller.hostname,
          exchangeHash,
        }),
      )
      .expect(403);

    expect(response.body).toMatchObject({ reason: 'proof.binding-mismatch' });
    expect(node.requests).toHaveLength(0);
  });

  it('refuses a proof signed by a key the caller does not publish as its identity key', async () => {
    const harnessed = await given();
    const { app, caller, node, exchangeHash } = harnessed;
    const nonce = await challenge(harnessed);

    const response = await request(app.getHttpServer())
      .post('/a2a/handshake/prove')
      .send({
        nonce,
        jws: (
          await proveBody(
            { identity: caller.keys.receipt, receipt: caller.keys.receipt },
            { nonce, calleeHost: CALLEE_HOST, callerHost: caller.hostname, exchangeHash },
          )
        ).jws,
        exchangeRequest: EXCHANGE_REQUEST,
      })
      .expect(403);

    expect(response.body).toMatchObject({ reason: 'proof.key-mismatch' });
    expect(node.requests).toHaveLength(0);
  });
});

describe('what the node answers is passed through, and only a decision is a decision', () => {
  it('passes a DECLINED decision back without a session', async () => {
    const harnessed = await given({
      nodeAnswer: () => ({ outcome: 'DECLINED', context: { reason_admin: { cedar: ['no permit'] } } }),
    });
    const { app, caller, exchangeHash } = harnessed;
    const hello = await request(app.getHttpServer()).post('/a2a/handshake/hello').send(helloBody(caller, exchangeHash));
    const response = await request(app.getHttpServer())
      .post('/a2a/handshake/prove')
      .send(
        await proveBody(caller.keys, {
          nonce: hello.body.challenge.nonce,
          calleeHost: CALLEE_HOST,
          callerHost: caller.hostname,
          exchangeHash,
        }),
      )
      .expect(200);

    expect(response.body.outcome).toBe('DECLINED');
    expect(response.body.sessionId).toBeUndefined();
  });

  it('reports a node failure as ERROR, never as a decision', async () => {
    const harnessed = await given({ nodeAnswer: () => ({ outcome: 'ERROR', reason: 'entity set is missing' }) });
    const { app, caller, exchangeHash } = harnessed;
    const hello = await request(app.getHttpServer()).post('/a2a/handshake/hello').send(helloBody(caller, exchangeHash));
    const response = await request(app.getHttpServer())
      .post('/a2a/handshake/prove')
      .send(
        await proveBody(caller.keys, {
          nonce: hello.body.challenge.nonce,
          calleeHost: CALLEE_HOST,
          callerHost: caller.hostname,
          exchangeHash,
        }),
      )
      .expect(502);

    expect(response.body).toMatchObject({ outcome: 'ERROR', detail: 'entity set is missing' });
  });
});

describe('a malformed request is rejected before any check runs', () => {
  it.each([
    ['an empty body', {}],
    ['no caller host', { callerKeyId: 'k', callerPolicyHash: 'p', callerPolicySigner: 's', exchangeHash: 'h' }],
  ])('refuses %s', async (_label, body) => {
    const { app, node } = await given();
    await request(app.getHttpServer()).post('/a2a/handshake/hello').send(body).expect(400);
    expect(node.requests).toHaveLength(0);
  });
});

describe('the gate does not accumulate state for callers that never prove', () => {
  it('prunes a verified caller whose proof never arrives', async () => {
    const harnessed = await given({ nonceTtlMs: 60_000 });
    const { app, caller, clock, exchangeHash } = harnessed;
    const nonces = app.get<NonceStore<unknown>>(NonceStore);

    await request(app.getHttpServer()).post('/a2a/handshake/hello').send(helloBody(caller, exchangeHash)).expect(200);
    expect(nonces.size).toBe(1);

    // Past the window. The second hello answers from the verdict cache with no network at all,
    // so without moving the clock both issues can land in the same millisecond — which is how
    // this test passed locally and failed on CI.
    clock.now += 60_001;

    await request(app.getHttpServer()).post('/a2a/handshake/hello').send(helloBody(caller, exchangeHash)).expect(200);
    expect(nonces.size).toBe(1);
  });

  it('keeps nothing once a proof has been spent', async () => {
    const harnessed = await given();
    const { app, caller, exchangeHash } = harnessed;
    const nonces = app.get<NonceStore<unknown>>(NonceStore);

    const hello = await request(app.getHttpServer())
      .post('/a2a/handshake/hello')
      .send(helloBody(caller, exchangeHash))
      .expect(200);
    expect(nonces.size).toBe(1);

    await request(app.getHttpServer())
      .post('/a2a/handshake/prove')
      .send(
        await proveBody(caller.keys, {
          nonce: hello.body.challenge.nonce,
          calleeHost: CALLEE_HOST,
          callerHost: caller.hostname,
          exchangeHash,
        }),
      )
      .expect(200);

    expect(nonces.size).toBe(0);
  });
});
