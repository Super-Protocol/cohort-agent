import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CLINIC_PROPOSAL, Cohort } from '../testing/index.js';

/**
 * `POST /internal/handshake/initiate` — the one way a handshake is started from
 * outside the node's own process (SUP-1269).
 *
 * The chart deploys three containers that share a network namespace and routes
 * nothing to this port, so what reaches it is something inside the Pod: today an
 * operator or the demo dashboard, from SUP-1248 the local agent. What these
 * tests pin is that going in this way reaches the *same* handshake — the real
 * one, with the real verdict — and that the endpoint validates what it is given
 * rather than handing a half-read body to the orchestrator.
 */
describe('the node starts a handshake when its own Pod asks it to', () => {
  let cohort: Cohort;

  beforeAll(async () => {
    cohort = await Cohort.start(['clinic', 'lab-a', 'lab-c']);
  }, 120_000);

  afterAll(async () => {
    await cohort?.stop();
  });

  const initiate = (body: unknown, from = 'clinic') =>
    fetch(`${cohort.peer(from).nodeOrigin}/internal/handshake/initiate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  const propose = (peerOrganization: string) => ({
    peerOrganization,
    datasetId: 'clinic-records',
    proposal: { ...CLINIC_PROPOSAL },
  });

  it('reaches the same ADMITTED the service reaches, session and passport included', async () => {
    const response = await initiate(propose('lab-a'));
    expect(response.status).toBe(200);

    const decision = (await response.json()) as Record<string, unknown>;
    expect(decision.outcome).toBe('ADMITTED');
    expect(decision.stage).toBe('boundary.admitted');
    expect(decision.sessionId).toMatch(/^[\w-]{20,}$/);
    expect(decision.passport).toMatchObject({ scope: { kMin: 10, kMax: 20 } });
  });

  it('reports a refusal as a decision with its stage, not as an HTTP failure', async () => {
    // Lab C attests to a digest nobody approved: BLOCKED, and the point of a 200
    // here is that the body is the verdict. A status code would make a refusal
    // indistinguishable from the endpoint being unreachable.
    const response = await initiate(propose('lab-c'));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      outcome: 'BLOCKED',
      stage: 'attestation.digest',
    });
  });

  it('refuses a body that is not an initiate request, naming the field', async () => {
    const response = await initiate({ peerOrganization: 'lab-a', datasetId: 'clinic-records' });
    expect(response.status).toBe(400);
    expect(JSON.stringify(await response.json())).toContain('proposal');
  });

  it('refuses a proposal that carries a passport scope the caller chose', async () => {
    // The three scope fields come from the scope this node was delegated, never
    // from whoever asked (ADR-003 item 5), so a proposal that names one is not a
    // proposal this node completes — it is a request it refuses to read.
    const response = await initiate({
      ...propose('lab-a'),
      proposal: { ...CLINIC_PROPOSAL, passportKMax: 1000 },
    });
    expect(response.status).toBe(400);
    expect(JSON.stringify(await response.json())).toContain('passportKMax');
  });

  it('does not let a peer reach it through the gate', async () => {
    // The same path on the public surface, which is the gate's. Nothing routes
    // it: whatever the gate answers, it must not be a handshake this node
    // started on a stranger's behalf.
    const response = await fetch(`${cohort.peer('clinic').gateOrigin}/internal/handshake/initiate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(propose('lab-a')),
    });
    expect(response.status).toBe(404);
  });
});
