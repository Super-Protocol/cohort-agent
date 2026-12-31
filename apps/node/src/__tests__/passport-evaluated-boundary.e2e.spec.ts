import { SPAN } from '@cohort-agent/receipts';
import type { BoundaryApplied, ConsoleBoundary, HandshakeDecision, PassportClaims } from '@cohort-agent/schemas';
import { decodeJwt } from 'jose';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { BoundaryService } from '../boundary/boundary.service.js';
import { type FakeIdentityProvider, startIdentityProvider } from '../testing/identity-provider.js';
import { CLINIC_PROPOSAL, Cohort, type Peer } from '../testing/index.js';

/**
 * An apply that lands in the window ADR-010 §2.2 opens, between a requester's own
 * evaluation and the passport it signs for the same exchange (SUP-1402).
 *
 * The Clinic evaluates its proposal, and before the passport is issued its own
 * officer applies a raised floor through the real console endpoint: the Cedar is
 * compiled, the generation is signed by the organization signing key, sealed and
 * switched in. From that instant the engine's hash and signer are generation 1's,
 * and the exchange in flight was decided under generation 0's.
 *
 * What the suite holds the code to is that **one** exchange makes **one** statement
 * about which boundary decided it. The hello, the remembered entry the egress
 * gateway reads and this node's own `handshake.policy.evaluate` receipt have named
 * the evaluation's hash since SUP-1380; the passport read the engine again a line
 * earlier and named whatever was in force by then. Nothing compares the two today,
 * so the defect was an auditing inconsistency rather than a refusal — the passport
 * is the caller's signed statement about which boundary it decided under, and a
 * signed statement that contradicts the receipts of the same exchange is the kind
 * of thing a sceptic is supposed to be able to rely on.
 *
 * The only thing arranged here is the apply's *timing*: it is awaited inside the
 * engine call, so the window is open in every run rather than in the one that
 * races. Everything else — the two pairs of containers, the provider, the
 * compiler, the signing key, the state volume, the engine swap — is the real path.
 */
describe('an apply between the evaluation and the passport', () => {
  let cohort: Cohort;
  let clinic: Peer;
  let lab: Peer;
  let idp: FakeIdentityProvider;
  /** The boundary the exchange was evaluated under: what every statement about it should name. */
  let evaluated: { hash: string; signer: string };
  /** The generation the officer applied inside the window. */
  let applied: BoundaryApplied | undefined;
  let decision: HandshakeDecision;
  /** The leaf of the chain the Clinic presented, decoded from the token it signed. */
  let presented: PassportClaims;

  beforeAll(async () => {
    idp = await startIdentityProvider({ displayName: 'Clinic identity' });
    cohort = await Cohort.start(['clinic', 'lab-a'], {
      identityProviders: { clinic: idp.pack },
      oidcClientSecrets: { clinic: 'the-consoles-secret' },
    });
    clinic = cohort.peer('clinic');
    lab = cohort.peer('lab-a');

    const boundary = clinic.node.get(BoundaryService);
    evaluated = { hash: boundary.policyHash, signer: boundary.signerKid };

    // The window: the real evaluation answers, the officer's apply lands, and only
    // then does the handshake go on to issue the passport for what was decided.
    const engine = boundary.engine;
    const evaluate = engine.evaluate.bind(engine);
    const window = vi.spyOn(engine, 'evaluate').mockImplementation(async (args) => {
      const evaluation = await evaluate(args);
      if (applied === undefined) applied = await raiseTheFloor();
      return evaluation;
    });

    try {
      decision = await clinic.handshake.initiate({
        peerOrganization: 'lab-a',
        datasetId: 'clinic-records',
        proposal: CLINIC_PROPOSAL,
      });
    } finally {
      window.mockRestore();
    }

    const chain = clinic.handshake.presentedChain(decision.exchangeHash, lab.hostname) ?? [];
    presented = decodeJwt(chain.at(-1) ?? '') as unknown as PassportClaims;
  }, 180_000);

  afterAll(async () => {
    await cohort?.stop();
    await idp?.close();
  });

  const officer = async (): Promise<string> => await idp.token({ roles: ['officer'], preferredUsername: 'c.officer' });

  const consoleBoundary = async (): Promise<ConsoleBoundary> =>
    (await (
      await fetch(`${clinic.nodeOrigin}/internal/console/boundary`, {
        headers: { accept: 'application/json', authorization: `Bearer ${await officer()}` },
      })
    ).json()) as ConsoleBoundary;

  /** The officer's own sentence with the minimum raised, applied the way the console applies it. */
  const raiseTheFloor = async (): Promise<BoundaryApplied> => {
    const page = await consoleBoundary();
    const response = await fetch(`${clinic.nodeOrigin}/internal/console/boundary/apply`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${await officer()}` },
      body: JSON.stringify({
        slots: page.slots.map((slot) => (slot.id === 'minimum' ? { ...slot, value: '15' } : slot)),
        // Pre-filled from the set in force and editable: the summary is the officer's
        // own reading of the rule and sits inside the hashed AST.
        summaries: Object.fromEntries(
          page.source
            .flatMap((file) => [...file.text.matchAll(/@id\("([^"]+)"\)\s*\n@summary\("((?:[^"\\]|\\.)*)"\)/g)])
            .map((match) => [match[1] as string, (match[2] as string).replace(/\\(["\\])/g, '$1')]),
        ),
        baseGeneration: page.generation ?? 0,
        reason: 'the floor moved while a handshake was in flight',
      }),
    });
    expect(response.status).toBe(200);
    return (await response.json()) as BoundaryApplied;
  };

  it('really opened the window: another generation is in force, signed by another key', () => {
    const boundary = clinic.node.get(BoundaryService);

    expect(applied?.generation).toBe(1);
    expect(applied?.policyHash).not.toBe(evaluated.hash);
    expect(boundary.policyHash).toBe(applied?.policyHash);
    // Generation 0 is the officer's signature over the pack's set; an applied one is
    // the node's over the officer's request (ADR-010 §2.4), so both halves moved.
    expect(boundary.signerKid).not.toBe(evaluated.signer);
  });

  it('still admits the exchange it decided before the apply', () => {
    expect(decision.outcome).toBe('ADMITTED');
    expect(presented.exchange.hash).toBe(decision.exchangeHash);
  });

  it('issues the passport under the boundary the exchange was evaluated under', () => {
    expect(presented.policy).toEqual(evaluated);
    // Not the engine's, which is what reading `BoundaryService` at issuance gave: a
    // passport naming generation 1 for a decision generation 0 made.
    expect(presented.policy.hash).not.toBe(applied?.policyHash);
    expect(presented.policy.signer).not.toBe(clinic.node.get(BoundaryService).signerKid);
  });

  it('is the one boundary the hello, the session and the receipts of this exchange name', () => {
    // What the responder was told, off its own gate's signed span.
    const proof = lab.gateReceipts
      .named('handshake.peer.proof')
      .filter((span) => span.attributes['exchange.hash'] === decision.exchangeHash);
    expect(proof.at(-1)?.attributes['policy.hash']).toBe(presented.policy.hash);

    // What the egress gateway compares a message against (ADR-010 §4.2).
    expect(clinic.handshake.requesterPolicyHash(decision.exchangeHash, lab.hostname)).toBe(presented.policy.hash);

    // And what this node's own evaluation wrote down.
    const evaluation = clinic.receipts
      .named(SPAN.handshakePolicyEvaluate)
      .filter((span) => span.attributes['exchange.hash'] === decision.exchangeHash);
    expect(evaluation.at(-1)?.attributes['policy.hash']).toBe(presented.policy.hash);
  });
});
