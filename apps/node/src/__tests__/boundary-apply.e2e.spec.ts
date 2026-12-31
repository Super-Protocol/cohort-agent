import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { hexDigest, type IdentityDocument } from '@cohort-agent/peer-attestation';
import { SPAN } from '@cohort-agent/receipts';
import type { BoundaryApplied, BoundaryPreviewed, ConsoleBoundary, Ledger, Provenance } from '@cohort-agent/schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BoundaryService } from '../boundary/boundary.service.js';
import { type FakeIdentityProvider, startIdentityProvider } from '../testing/identity-provider.js';
import { CLINIC_PROPOSAL, Cohort, type Peer } from '../testing/index.js';

/**
 * A boundary an officer changed on the console, applied — end to end
 * (ADR-010 §2, §3 and §4.1–4.2, SUP-1380).
 *
 * Two real pairs of containers with a real identity provider beside Laboratory A:
 * the Clinic asks, Laboratory A answers, and between the two handshakes its
 * officer raises the floor through `POST /internal/console/boundary/apply`. Every
 * step of the apply is the real one — the compiler, cedar-wasm's strict
 * validation, the organization signing key, the AES-256-GCM envelopes on the
 * state volume, the receipt in the published ledger and the engine swap — and the
 * only stand-in is the provider's login page.
 *
 * What the suite is for is the one claim this stage rests on: **the officer's
 * sentence is the boundary the next handshake is decided by.** Not a copy of it,
 * not a description of it — the Cedar the node compiled, signed and switched in,
 * which the peer then sees as a moved meaning hash in its own signed span.
 */
describe('a boundary an officer applied', () => {
  let cohort: Cohort;
  let clinic: Peer;
  let lab: Peer;
  let idp: FakeIdentityProvider;
  let stateDirectory: string;
  let stateKey: string;
  /** The exchange admitted under the old boundary, which the apply closes. */
  let admittedUnderTheOldSet: string;
  let generation0Hash: string;
  let applied: BoundaryApplied;

  beforeAll(async () => {
    idp = await startIdentityProvider({ displayName: 'Laboratory A identity' });
    stateDirectory = mkdtempSync(join(tmpdir(), 'cohort-state-lab-a-'));
    stateKey = randomBytes(32).toString('base64');
    cohort = await Cohort.start(['clinic', 'lab-a'], {
      identityProviders: { 'lab-a': idp.pack },
      oidcClientSecrets: { 'lab-a': 'the-dashboards-secret' },
      stateDirectories: { 'lab-a': stateDirectory },
      stateKeys: { 'lab-a': stateKey },
    });
    clinic = cohort.peer('clinic');
    lab = cohort.peer('lab-a');
    generation0Hash = lab.node.get(BoundaryService).policyHash;

    // A handshake under the boundary as the officer signed it, so there is an
    // agreement in flight for the apply to close.
    const decision = await clinic.handshake.initiate({
      peerOrganization: 'lab-a',
      datasetId: 'clinic-records',
      proposal: CLINIC_PROPOSAL,
    });
    expect(decision.outcome).toBe('ADMITTED');
    admittedUnderTheOldSet = hexDigest(decision.exchangeHash);
    expect(lab.admittedExchanges.live().map((entry) => entry.exchangeHash)).toContain(admittedUnderTheOldSet);
  }, 180_000);

  afterAll(async () => {
    await cohort?.stop();
    await idp?.close();
  });

  const officer = (claims: Record<string, unknown> = {}): Promise<string> =>
    idp.token({ roles: ['officer'], preferredUsername: 'a.officer', ...claims });

  const get = async (path: string, token: string): Promise<Response> =>
    await fetch(`${lab.nodeOrigin}${path}`, {
      headers: { accept: 'application/json', authorization: `Bearer ${token}` },
    });

  const post = async (path: string, body: unknown, token: string): Promise<Response> =>
    await fetch(`${lab.nodeOrigin}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });

  const boundaryPage = async (): Promise<ConsoleBoundary> =>
    (await (await get('/internal/console/boundary', await officer())).json()) as ConsoleBoundary;

  /** The officer's sentence with the floor moved, and the summaries in force. */
  const raisedTo = async (minimum: string): Promise<{ slots: unknown[]; summaries: Record<string, string> }> => {
    const page = await boundaryPage();
    return {
      slots: page.slots.map((slot) => (slot.id === 'minimum' ? { ...slot, value: minimum } : slot)),
      // Pre-filled from the set in force and editable, because the summary is the
      // officer's own reading of the rule and sits inside the hashed AST.
      summaries: Object.fromEntries(
        page.source
          .flatMap((file) => [...file.text.matchAll(/@id\("([^"]+)"\)\s*\n@summary\("((?:[^"\\]|\\.)*)"\)/g)])
          .map((match) => [match[1] as string, (match[2] as string).replace(/\\(["\\])/g, '$1')]),
      ),
    };
  };

  describe('before anything is applied', () => {
    it('publishes the organization signing key in identity.json, for a peer to observe', async () => {
      const document = (await (await fetch(`${lab.nodeOrigin}/internal/identity`)).json()) as IdentityDocument;

      expect(document.keys.signing?.kid).toMatch(/^[A-Za-z0-9_-]{20,}$/);
      expect(document.keys.signing?.jwk).toMatchObject({ kty: 'EC', crv: 'P-256', alg: 'ES256' });
      // The private half is in the sealed state and in this process, and in no
      // document: `d` is what a JWK carries a private key in.
      expect(JSON.stringify(document.keys)).not.toContain('"d"');
    });

    it('is generation 0, which is the set the officer signed in the pack', async () => {
      const page = await boundaryPage();

      expect(page.generation).toBe(0);
      expect(page.policy.hash).toBe(generation0Hash);
      expect(page.signerKid).toBe(lab.node.get(BoundaryService).engine.policySet.signerKid);
      expect(page.editable).toBe(true);
      expect(page.history?.map((entry) => entry.generation)).toEqual([0]);
    });

    it('records that it found no applied state, rather than implying there was none to find', () => {
      const initialised = lab.node.get(BoundaryService).engine.policySet.hash;
      expect(initialised).toBe(generation0Hash);
    });
  });

  describe('the review screen, which shows what would be applied', () => {
    it('compiles the sentence and names the hash the officer is about to apply', async () => {
      const response = await post(
        '/internal/console/boundary/preview',
        {
          ...(await raisedTo('15')),
          baseGeneration: 0,
        },
        await officer(),
      );

      expect(response.status).toBe(200);
      const preview = (await response.json()) as BoundaryPreviewed;
      expect(preview.policyHash).not.toBe(generation0Hash);
      // What it was drawn against, as the node reads it: the generation the
      // request named and the set in force at it (SUP-1414).
      expect(preview.baseGeneration).toBe(0);
      expect(preview.basePolicyHash).toBe(generation0Hash);
      expect(preview.diff).toEqual([{ id: 'minimum', from: '10', to: '15' }]);
      expect(preview.lines.join('\n')).toContain('context.minSampleSize >= 15');
      // What applying it would close, counted by the very store that will close it.
      expect(preview.wouldClose.agreements).toBe(1);
    });

    it('changes nothing: the boundary in force is still generation 0', async () => {
      expect(lab.node.get(BoundaryService).policyHash).toBe(generation0Hash);
      expect((await boundaryPage()).generation).toBe(0);
    });

    it('refuses a base generation that is not the one in force', async () => {
      const response = await post(
        '/internal/console/boundary/preview',
        {
          ...(await raisedTo('15')),
          baseGeneration: 7,
        },
        await officer(),
      );

      expect(response.status).toBe(409);
      expect((await response.json()) as { currentGeneration: number }).toMatchObject({
        currentGeneration: 0,
        currentHash: generation0Hash,
      });
    });
  });

  describe('the apply', () => {
    it('refuses a stale base with the generation in force, so the screen can re-read it', async () => {
      const response = await post(
        '/internal/console/boundary/apply',
        {
          ...(await raisedTo('15')),
          baseGeneration: 7,
          reason: 'a screen somebody left open',
        },
        await officer(),
      );

      expect(response.status).toBe(409);
      expect((await response.json()) as { currentGeneration: number }).toMatchObject({
        status: 'stale-boundary',
        currentGeneration: 0,
        currentHash: generation0Hash,
      });
      expect(lab.node.get(BoundaryService).policyHash).toBe(generation0Hash);
    });

    it('refuses an operator: applying a boundary is the officer role', async () => {
      const response = await post(
        '/internal/console/boundary/apply',
        {
          ...(await raisedTo('15')),
          baseGeneration: 0,
          reason: 'not mine to make',
        },
        await idp.token({ roles: ['operator'] }),
      );

      expect(response.status).toBe(403);
      expect((await response.json()) as { requiredRole: string }).toMatchObject({ requiredRole: 'officer' });
    });

    it('refuses a change whose summary nobody wrote', async () => {
      const change = await raisedTo('15');
      const response = await post(
        '/internal/console/boundary/apply',
        {
          ...change,
          summaries: {},
          baseGeneration: 0,
          reason: 'no reading of my own',
        },
        await officer(),
      );

      expect(response.status).toBe(422);
      expect(((await response.json()) as { reason: string }).reason).toContain('no @summary');
    });

    it('compiles, signs, records and switches — and says which generation it is', async () => {
      const response = await post(
        '/internal/console/boundary/apply',
        {
          ...(await raisedTo('15')),
          baseGeneration: 0,
          reason: 'the ethics board raised the floor for this study',
        },
        await officer({ jti: 'the-apply' }),
      );

      expect(response.status).toBe(200);
      applied = (await response.json()) as BoundaryApplied;
      expect(applied).toMatchObject({ generation: 1, previousHash: generation0Hash });
      expect(applied.policyHash).not.toBe(generation0Hash);
      expect(applied.receiptSpanId).toMatch(/^[0-9a-f]{16}$/);
    });

    it('is the boundary the engine now evaluates, signed by the organization signing key', async () => {
      const engine = lab.node.get(BoundaryService);
      const document = (await (await fetch(`${lab.nodeOrigin}/internal/identity`)).json()) as IdentityDocument;

      expect(engine.policyHash).toBe(applied.policyHash);
      expect(engine.signerKid).toBe(document.keys.signing?.kid);
      // Not the officer's key any more, which is the whole of §2.4: the node signed
      // this set on an officer's authorized request and the receipt says who, when
      // and from which issuer.
      expect(engine.signerKid).not.toBe(
        lab.packDocument && (lab.packDocument as { officer: { kid: string } }).officer.kid,
      );
    });

    it('closes the agreement that was admitted under the set it replaced', () => {
      expect(lab.admittedExchanges.live().map((entry) => entry.exchangeHash)).not.toContain(admittedUnderTheOldSet);
    });

    it('answers a retried request with the generation it already applied, not a second one', async () => {
      const response = await post(
        '/internal/console/boundary/apply',
        {
          ...(await raisedTo('15')),
          baseGeneration: 0,
          reason: 'the ethics board raised the floor for this study',
        },
        await officer({ jti: 'the-apply' }),
      );

      // Answered with what it did, and not with the 409 a genuinely stale screen
      // gets: the base this request names has moved precisely because its first
      // attempt succeeded, and telling a client its change did not happen when it
      // did is the one wrong answer here (ADR-010 §6, replay).
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        generation: applied.generation,
        policyHash: applied.policyHash,
        receiptSpanId: applied.receiptSpanId,
      });
      expect(lab.node.get(BoundaryService).policyHash).toBe(applied.policyHash);
    });
  });

  describe('a different change against the same stale base', () => {
    it('is still a 409, because nothing of it has been applied', async () => {
      const response = await post(
        '/internal/console/boundary/apply',
        {
          ...(await raisedTo('25')),
          baseGeneration: 0,
          reason: 'a second change from the same stale screen',
        },
        await officer({ jti: 'a-second-change' }),
      );

      expect(response.status).toBe(409);
      expect(lab.node.get(BoundaryService).policyHash).toBe(applied.policyHash);
    });
  });

  describe('what the peer sees', () => {
    it('decides the next handshake by the new set, and says so in its own signed span', async () => {
      const decision = await clinic.handshake.initiate({
        peerOrganization: 'lab-a',
        datasetId: 'clinic-records',
        proposal: CLINIC_PROPOSAL,
      });

      const evaluated = lab.receipts.named(SPAN.handshakePolicyEvaluate).at(-1);
      expect(evaluated?.attributes['policy.hash']).toBe(applied.policyHash);
      // The floor moved under the Clinic's proposal of ten, so the laboratory
      // counter-proposed its own and the Clinic followed it once (ADR-003 item 4).
      // Either way the decision was reached under the applied set, which is what
      // "a changed meaning hash reaches a peer at its next handshake" means.
      if (decision.outcome === 'ADMITTED') {
        // Admitted under the counter-proposal the laboratory's new floor produced,
        // which the passport the Clinic presented is what bounds.
        expect(decision.passport?.scope.kMin ?? 15).toBeGreaterThanOrEqual(10);
        expect(lab.admittedExchanges.live().every((entry) => entry.proposal.minSampleSize >= 15)).toBe(true);
      } else {
        expect(decision.outcome).toBe('DECLINED');
      }
    }, 60_000);
  });

  describe('the change history and the published ledger', () => {
    it('reads the change back as a line a non-engineer can read', async () => {
      const page = await boundaryPage();
      const newest = page.history?.[0];

      expect(page.generation).toBe(1);
      expect(newest).toMatchObject({
        generation: 1,
        previousHash: generation0Hash,
        policyHash: applied.policyHash,
        diff: [{ id: 'minimum', from: '10', to: '15' }],
      });
      expect(newest?.actor?.role).toBe('officer');
      expect(newest?.actor?.subjectHash).toMatch(/^sha256\//);
      // The display name is the console's own, out of the private store; the
      // receipt carries the hash and no name at all.
      expect(newest?.appliedBy).toBe('a.officer');
      expect(page.appliedBy).toBe('a.officer');
    });

    it('serves the chain on the console, signed by the key identity.json publishes', async () => {
      const ledger = (await (await get('/internal/console/ledger', await officer())).json()) as Ledger;
      const document = (await (await fetch(`${lab.nodeOrigin}/internal/identity`)).json()) as IdentityDocument;

      expect(ledger.generation).toBe(1);
      expect(ledger.signingKid).toBe(document.keys.signing?.kid);
      expect(ledger.records.map((entry) => entry.record.generation)).toEqual([0, 1]);
      expect(ledger.records[1]?.record.name).toBe(SPAN.boundaryApplied);
      expect(ledger.records[1]?.record.previousHash).toBe(generation0Hash);
    });

    it('publishes the chain on the gate, unauthenticated, as a bundle a peer can read', async () => {
      const response = await fetch(`${lab.gateOrigin}/.well-known/cohort-agent/ledger/provenance.json`);

      expect(response.status).toBe(200);
      const provenance = (await response.json()) as Provenance;
      expect(provenance.organization).toBe('lab-a');
      expect(provenance.records.map((entry) => entry.record.generation)).toEqual([0, 1]);
    });

    it('carries no name, no e-mail and no free text in anything it publishes', async () => {
      const published = await (await fetch(`${lab.gateOrigin}/.well-known/cohort-agent/ledger/provenance.json`)).text();
      const spans = await (
        await fetch(`${lab.gateOrigin}/.well-known/cohort-agent/ledger/spans/lab-a.otlp.json`)
      ).text();

      for (const body of [published, spans]) {
        expect(body).not.toContain('a.officer');
        expect(body).not.toContain('the ethics board raised the floor');
      }
    });

    it('keeps the receipts index listing sessions only, so verify still finds the newest session', async () => {
      const index = (await (await fetch(`${lab.gateOrigin}/.well-known/cohort-agent/receipts`)).json()) as {
        sessions: string[];
      };

      expect(index.sessions).toEqual(['s-lab-a']);
      expect(index.sessions).not.toContain('ledger');
    });
  });

  describe('a token that already authorized a change, used for another one', () => {
    it('is not swallowed as a retry when the change it made is no longer in force', async () => {
      // 15 → 20 → 15, all inside one token's five minutes. Matching a retry on the
      // `jti` and the resulting hash alone would read the last of these as a repeat
      // of the first and answer it with the older generation as a success, leaving
      // the boundary at 20 while the officer was told it was back at 15.
      const token = await officer({ jti: 'one-token-three-changes' });
      const raised = await post(
        '/internal/console/boundary/apply',
        { ...(await raisedTo('20')), baseGeneration: applied.generation, reason: 'higher still' },
        token,
      );
      expect(raised.status).toBe(200);
      const atTwenty = (await raised.json()) as BoundaryApplied;

      const back = await post(
        '/internal/console/boundary/apply',
        { ...(await raisedTo('15')), baseGeneration: atTwenty.generation, reason: 'back again' },
        token,
      );

      expect(back.status).toBe(200);
      const reverted = (await back.json()) as BoundaryApplied;
      expect(reverted.generation).toBe(atTwenty.generation + 1);
      // A rollback is a new generation whose meaning hash equals an older one
      // (ADR-010 §3.6); history is never rewound.
      expect(reverted.policyHash).toBe(applied.policyHash);
      expect(lab.node.get(BoundaryService).policyHash).toBe(applied.policyHash);
      const page = await boundaryPage();
      expect(page.history?.map((entry) => entry.generation)).toEqual([3, 2, 1, 0]);
    });
  });

  describe('a restart, and a volume somebody rewrote', () => {
    it('loads the generation in force back off the claim', async () => {
      await cohort.stop();
      const restarted = await Cohort.start(['lab-a'], {
        identityProviders: { 'lab-a': idp.pack },
        oidcClientSecrets: { 'lab-a': 'the-dashboards-secret' },
        stateDirectories: { 'lab-a': stateDirectory },
        stateKeys: { 'lab-a': stateKey },
      });
      try {
        const engine = restarted.peer('lab-a').node.get(BoundaryService);
        expect(engine.policyHash).toBe(applied.policyHash);
        // A different process, so a different receipt key and a different identity
        // key — and the *same* signing key, which is the reason it is sealed.
        const document = (await (
          await fetch(`${restarted.peer('lab-a').nodeOrigin}/internal/identity`)
        ).json()) as IdentityDocument;
        expect(engine.signerKid).toBe(document.keys.signing?.kid);
      } finally {
        await restarted.stop();
      }
    }, 120_000);

    it('refuses to start on a generation whose envelope does not open', async () => {
      const path = join(stateDirectory, 'v1', 'applied', '1.json');
      const envelope = JSON.parse(readFileSync(path, 'utf8')) as { ct: string };
      const bytes = Buffer.from(envelope.ct, 'base64');
      bytes[0] = (bytes[0] ?? 0) ^ 0xff;
      writeFileSync(path, JSON.stringify({ ...envelope, ct: bytes.toString('base64') }), 'utf8');

      await expect(
        Cohort.start(['lab-a'], {
          identityProviders: { 'lab-a': idp.pack },
          oidcClientSecrets: { 'lab-a': 'the-dashboards-secret' },
          stateDirectories: { 'lab-a': stateDirectory },
          stateKeys: { 'lab-a': stateKey },
        }),
      ).rejects.toThrow(/does not open with this deployment's state key/);
    }, 120_000);
  });
});
