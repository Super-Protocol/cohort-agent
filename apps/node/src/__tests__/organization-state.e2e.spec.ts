import { randomBytes } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { IdentityDocument } from '@cohort-agent/peer-attestation';
import { type BundleManifest, payloadsFromSpansFile, SPAN, spanIdOf } from '@cohort-agent/receipts';
import type { BoundaryApplied, ConsoleBoundary, Ledger, Provenance } from '@cohort-agent/schemas';
import { afterEach, describe, expect, it } from 'vitest';

import { BoundaryService } from '../boundary/boundary.service.js';
import { Cohort } from '../testing/cohort.js';
import { type FakeIdentityProvider, startIdentityProvider } from '../testing/identity-provider.js';
import { policySetWithout } from '../testing/policy-sets.js';

/**
 * What a start makes of the state volume it finds (ADR-010 §3.4 and §3.6).
 *
 * Four starts, and the difference between them is the whole of the durability
 * design: generation 0 **is** the pack, the chain is anchored to the officer's
 * signature over it, and the only path that discards applied state is the
 * out-of-band officer re-signing a pack — which wins, archives what was there,
 * and says so.
 *
 * The fourth is the one that keeps the recording stand valid: a deployment whose
 * pack names no identity provider has no signing key, no state and no apply, and
 * behaves exactly as `main` did before stage 2.
 */
describe('the applied state a start finds', () => {
  let cohort: Cohort | undefined;
  let idp: FakeIdentityProvider | undefined;

  afterEach(async () => {
    await cohort?.stop();
    cohort = undefined;
    await idp?.close();
    idp = undefined;
  });

  const start = async (options: {
    stateDirectory: string;
    stateKey: string;
    policySet?: string;
    provider?: FakeIdentityProvider;
  }): Promise<Cohort> =>
    await Cohort.start(['lab-a'], {
      ...(options.provider === undefined ? {} : { identityProviders: { 'lab-a': options.provider.pack } }),
      stateDirectories: { 'lab-a': options.stateDirectory },
      stateKeys: { 'lab-a': options.stateKey },
      ...(options.policySet === undefined ? {} : { policySets: { 'lab-a': options.policySet } }),
    });

  /**
   * An officer raising the floor on the console, which is the change the chain
   * and the ledger's spans then have to agree about.
   */
  const raiseTheFloor = async (
    run: Cohort,
    provider: FakeIdentityProvider,
    minimum: string,
    baseGeneration: number,
  ): Promise<BoundaryApplied> => {
    const origin = run.peer('lab-a').nodeOrigin;
    const token = await provider.token({ roles: ['officer'], preferredUsername: 'a.officer' });
    const authorized = { accept: 'application/json', authorization: `Bearer ${token}` };
    const page = (await (
      await fetch(`${origin}/internal/console/boundary`, { headers: authorized })
    ).json()) as ConsoleBoundary;
    const response = await fetch(`${origin}/internal/console/boundary/apply`, {
      method: 'POST',
      headers: { ...authorized, 'content-type': 'application/json' },
      body: JSON.stringify({
        slots: page.slots.map((slot) => (slot.id === 'minimum' ? { ...slot, value: minimum } : slot)),
        // Pre-filled from the set in force, as the screen hands them back: the
        // summary is the officer's own reading of the rule and sits inside the
        // hashed AST.
        summaries: Object.fromEntries(
          page.source
            .flatMap((file) => [...file.text.matchAll(/@id\("([^"]+)"\)\s*\n@summary\("((?:[^"\\]|\\.)*)"\)/g)])
            .map((match) => [match[1] as string, (match[2] as string).replace(/\\(["\\])/g, '$1')]),
        ),
        baseGeneration,
        reason: 'the ethics board raised the floor',
      }),
    });
    expect(response.status).toBe(200);
    return (await response.json()) as BoundaryApplied;
  };

  /** The ledger as an unauthenticated reader on the gate gets it. */
  const publishedLedger = async (
    run: Cohort,
  ): Promise<{ manifest: BundleManifest; spanIds: string[]; names: string[]; provenance: Provenance }> => {
    const gate = `${run.peer('lab-a').gateOrigin}/.well-known/cohort-agent/ledger`;
    const manifest = (await (await fetch(gate)).json()) as BundleManifest;
    const spans = payloadsFromSpansFile(await (await fetch(`${gate}/spans/lab-a.otlp.json`)).text());
    const provenance = (await (await fetch(`${gate}/provenance.json`)).json()) as Provenance;
    return {
      manifest,
      spanIds: spans.map(spanIdOf),
      names: spans.map((payload) => (payload.span as { name: string }).name),
      provenance,
    };
  };

  const identityOf = async (run: Cohort): Promise<IdentityDocument> =>
    (await (await fetch(`${run.peer('lab-a').nodeOrigin}/internal/identity`)).json()) as IdentityDocument;

  const ledgerOf = async (run: Cohort, provider: FakeIdentityProvider): Promise<Ledger> =>
    (await (
      await fetch(`${run.peer('lab-a').nodeOrigin}/internal/console/ledger`, {
        headers: { authorization: `Bearer ${await provider.token({ roles: ['viewer'] })}` },
      })
    ).json()) as Ledger;

  it('rebuilds generation 0 from the pack on an empty claim, and records that it found none', async () => {
    idp = await startIdentityProvider();
    const stateDirectory = await mkdtemp(join(tmpdir(), 'cohort-state-'));
    cohort = await start({ stateDirectory, stateKey: randomBytes(32).toString('base64'), provider: idp });

    const ledger = await ledgerOf(cohort, idp);
    const origin = ledger.records[0]?.record;

    expect(ledger.generation).toBe(0);
    expect(origin?.name).toBe(SPAN.consoleInitialised);
    // An empty claim is a first start, a listing version move or a boot of the
    // confidential VM, whose state disk the platform wipes. All three look the
    // same from inside the Pod, and `state.absent` is the honest answer to all
    // three (§3.6).
    expect(origin?.reason).toBe('state.absent');
    // Generation 0 is the officer's own set and is signed by the officer's own
    // key, not by the key this node generated.
    const document = (await (
      await fetch(`${cohort.peer('lab-a').nodeOrigin}/internal/identity`)
    ).json()) as IdentityDocument;
    expect(origin?.signerKid).not.toBe(document.keys.signing?.kid);
    expect(origin?.signerKid).toBe(cohort.peer('lab-a').node.get(BoundaryService).signerKid);
  }, 120_000);

  it('keeps the same signing key across a restart, which is why it is sealed at all', async () => {
    idp = await startIdentityProvider();
    const stateDirectory = await mkdtemp(join(tmpdir(), 'cohort-state-'));
    const stateKey = randomBytes(32).toString('base64');

    const first = await start({ stateDirectory, stateKey, provider: idp });
    const before = (await (
      await fetch(`${first.peer('lab-a').nodeOrigin}/internal/identity`)
    ).json()) as IdentityDocument;
    await first.stop();

    cohort = await start({ stateDirectory, stateKey, provider: idp });
    const after = (await (
      await fetch(`${cohort.peer('lab-a').nodeOrigin}/internal/identity`)
    ).json()) as IdentityDocument;

    expect(after.keys.signing?.kid).toBe(before.keys.signing?.kid);
    // The other two keys are per-process and must not survive: a long-lived A2A
    // identity key would be a key the deployment's evidence no longer binds.
    expect(after.keys.identity.kid).not.toBe(before.keys.identity.kid);
    expect(after.keys.receipt.kid).not.toBe(before.keys.receipt.kid);
  }, 120_000);

  it('publishes the public halves the previous process held, so its receipts stay checkable', async () => {
    idp = await startIdentityProvider();
    const stateDirectory = await mkdtemp(join(tmpdir(), 'cohort-state-'));
    const stateKey = randomBytes(32).toString('base64');

    const first = await start({ stateDirectory, stateKey, provider: idp });
    const before = await identityOf(first);
    await first.stop();

    cohort = await start({ stateDirectory, stateKey, provider: idp });
    const after = await identityOf(cohort);

    // The session store on this claim outlives the Pod, so the spans the first
    // process signed are still published — and the key each of them was signed
    // with is published here or nowhere (SUP-1430).
    expect(after.keys.retiredIdentity).toEqual([
      expect.objectContaining({ kid: before.keys.identity.kid, instance: before.instance }),
    ]);
    expect(after.keys.retiredReceipt).toEqual([
      expect.objectContaining({ kid: before.keys.receipt.kid, instance: before.instance }),
    ]);
    // `retiredAt` is this start and not the end of the process that held them:
    // no later process can know when an earlier one stopped.
    expect(Date.parse(String(after.keys.retiredReceipt?.[0]?.retiredAt))).toBeGreaterThan(
      Date.parse(before.issuedAt) - 1,
    );
    // Public halves only. A retired key verifies what it signed and signs nothing
    // ever again, so there is no private material to keep and none is kept.
    expect(JSON.stringify(after.keys.retiredReceipt)).not.toContain('"d"');
  }, 180_000);

  it('gives a deployment with no claim no history at all, not an empty one', async () => {
    // No identity provider, so no state volume: such a node's receipt store goes
    // with its Pod, and a published empty list would be a claim about a past it
    // does not have.
    cohort = await Cohort.start(['lab-a']);
    const document = await identityOf(cohort);

    expect(document.keys).not.toHaveProperty('retiredIdentity');
    expect(document.keys).not.toHaveProperty('retiredReceipt');
  }, 120_000);

  it("re-anchors from a pack whose origin set is not the chain's, and archives what was there", async () => {
    idp = await startIdentityProvider();
    const stateDirectory = await mkdtemp(join(tmpdir(), 'cohort-state-'));
    const stateKey = randomBytes(32).toString('base64');

    const first = await start({ stateDirectory, stateKey, provider: idp });
    const originHash = first.peer('lab-a').node.get(BoundaryService).policyHash;
    await first.stop();

    // The officer re-signed the pack over a different origin set. That is a
    // deliberate reset by the organization and it wins — it is the emergency path
    // out of a node whose applied state nobody can reach any other way.
    const reSigned = await policySetWithout({ organization: 'lab-a', policyId: 'clinic-psi-run' });
    cohort = await start({ stateDirectory, stateKey, provider: idp, policySet: reSigned });

    const ledger = await ledgerOf(cohort, idp);
    const origin = ledger.records[0]?.record;

    expect(ledger.generation).toBe(0);
    expect(origin?.name).toBe(SPAN.stateRestored);
    expect(origin?.reason).toBe('pack.superseded');
    expect(origin?.policyHash).not.toBe(originHash);
    expect(cohort.peer('lab-a').node.get(BoundaryService).policyHash).toBe(origin?.policyHash);
  }, 120_000);

  it('gives a deployment whose pack names no provider no signing key, no state and no apply', async () => {
    cohort = await Cohort.start(['lab-a']);
    const peer = cohort.peer('lab-a');

    const document = (await (await fetch(`${peer.nodeOrigin}/internal/identity`)).json()) as IdentityDocument;
    expect(document.keys.signing).toBeUndefined();
    expect(document.keys.retiredSigning).toBeUndefined();

    // The guard allows everything on such a node — there is no provider to
    // authenticate anybody against — and the apply route then answers that this
    // deployment applies nothing, which is a different screen from a 403.
    const applied = await fetch(`${peer.nodeOrigin}/internal/console/boundary/apply`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        slots: [{ id: 'minimum', value: '15', effect: 'permit', source: 'clinic-aggregates' }],
        summaries: { 'clinic-aggregates': 'anything' },
        // Generation 0, which is what a node with no applied state is on: the
        // refusal is about the deployment and not about the base it names.
        baseGeneration: 0,
        reason: 'nothing here applies a change',
      }),
    });
    expect(applied.status).toBe(404);
    expect(((await applied.json()) as { status: string }).status).toBe('no-identity-provider');

    // And the ledger is not served at all, rather than served empty.
    expect((await fetch(`${peer.gateOrigin}/.well-known/cohort-agent/ledger`)).status).toBe(404);
  }, 120_000);
  it('publishes the spans of every start, so a restart does not empty the ledger it serves', async () => {
    idp = await startIdentityProvider();
    const stateDirectory = await mkdtemp(join(tmpdir(), 'cohort-state-'));
    const stateKey = randomBytes(32).toString('base64');

    const first = await start({ stateDirectory, stateKey, provider: idp });
    const generation1 = await raiseTheFloor(first, idp, '15', 0);
    const before = await publishedLedger(first);
    expect(before.names.filter((name) => name === SPAN.boundaryApplied)).toHaveLength(1);
    await first.stop();

    // The restart: the same claim, a new process, and therefore a new receipt key
    // — the very thing the store used to be emptied for.
    cohort = await start({ stateDirectory, stateKey, provider: idp });
    const generation2 = await raiseTheFloor(cohort, idp, '20', generation1.generation);
    const after = await publishedLedger(cohort);

    // The chain and the spans say the same thing. Before SUP-1431 this was
    // `provenance.json` with the whole chain beside a spans file of 26 bytes —
    // an empty OTLP request — which is the one shape a reader cannot tell from a
    // node that invented its chain.
    expect(after.provenance.records.map((entry) => entry.record.generation)).toEqual([0, 1, 2]);
    expect(after.names.filter((name) => name === SPAN.boundaryApplied)).toHaveLength(2);
    // Every span the first process published is still published, including the
    // `console.initialised` of the start that rebuilt generation 0.
    expect(before.spanIds.every((id) => after.spanIds.includes(id))).toBe(true);
    // And every record that names a receipt can be lined up with it. Generation 0
    // was rebuilt from the pack and names none — no console request produced it;
    // generation 1 was applied by a process that is gone.
    const named = after.provenance.records
      .map((entry) => entry.record.receiptSpanId)
      .filter((id): id is string => id !== undefined);
    expect(named).toEqual([generation1.receiptSpanId, generation2.receiptSpanId]);
    for (const id of named) expect(after.spanIds).toContain(id);

    // And the manifest says the store is durable, so a reader who finds no span
    // for a record knows which of the two absences it is looking at.
    expect(after.manifest.durable).toBe(true);
  }, 180_000);
});
