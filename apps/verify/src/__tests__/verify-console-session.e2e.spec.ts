import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  CLINIC_DATASET,
  Cohort,
  DeterministicModel,
  type FakeIdentityProvider,
  LAB_A_DATASET,
  type Peer,
  PHARMA_BRIEF,
  startIdentityProvider,
} from '@cohort-agent/node/testing';
import type { SessionStart } from '@cohort-agent/schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { assembleBundle } from '../verify/fetch.js';

/**
 * `verify --from` over a session an operator started from the console
 * (ADR-010 §5.1 acceptance).
 *
 * This is the claim the whole of §5.1 is for, from the reader's end. Before it,
 * merging a session's parts meant setting `COHORT_SESSION_ID` to the same value
 * across five deployments — a recording's trick, not something an operator can do
 * from a console. Here the sponsor's node mints `s-<ulid>`, the id travels in the
 * hello to the Clinic and from the Clinic to the laboratory it delegates to, and
 * a reader with three hostnames and no session id at all assembles one bundle.
 *
 * The assembly is the real one: each node serves its own part through its own gate
 * at `/.well-known/cohort-agent/receipts/<session-id>/`, every file is checked
 * against the hash in the manifest it travelled with, and the only thing a local
 * `fetch` cannot do — reach a public hostname — is what the fetcher below maps to
 * the gate in this process.
 */
describe('verify --from over a console-started session', () => {
  const ORGANIZATIONS = ['pharma', 'clinic', 'lab-a'] as const;

  let cohort: Cohort;
  let idp: FakeIdentityProvider;
  let peers: Peer[];
  let started: SessionStart;

  beforeAll(async () => {
    idp = await startIdentityProvider({ displayName: 'Pharma identity' });
    cohort = await Cohort.start([...ORGANIZATIONS], {
      datasets: { clinic: CLINIC_DATASET, 'lab-a': LAB_A_DATASET },
      studyBriefs: { pharma: PHARMA_BRIEF },
      models: { clinic: new DeterministicModel() },
      identityProviders: { pharma: idp.pack },
      oidcClientSecrets: { pharma: 'the-dashboards-secret' },
      // The production receipt transport: every span in the parts below is signed
      // by the signing span processor with the key each node's `identity.json`
      // publishes, which is what the merge checks each file against.
      signedReceipts: true,
    });
    peers = ORGANIZATIONS.map((organization) => cohort.peer(organization));

    const response = await fetch(`${cohort.peer('pharma').nodeOrigin}/internal/console/sessions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${await idp.token({ roles: ['operator'], preferredUsername: 'p.operator' })}`,
      },
      body: JSON.stringify({ requestedBy: 'operator' }),
    });
    expect(response.status).toBe(202);
    started = (await response.json()) as SessionStart;
    expect(started.accepted).toBe(true);

    await cohort.peer('pharma').driver.opening;
    await cohort.peer('clinic').sessionState.quiet();
    for (const peer of peers) await peer.receipts.flush();
  }, 300_000);

  afterAll(async () => {
    await cohort?.stop();
    await idp?.close();
  });

  it('resolves the session from the hostnames alone, newest first', async () => {
    const out = await mkdtemp(join(tmpdir(), 'cohort-console-bundle-'));
    const assembled = await assembleBundle({
      // No `--session`: the no-argument form asks each host what it publishes and
      // takes the first entry, which the index serves newest first. The session an
      // operator just started is the one they are asking about.
      hosts: peers.map((peer) => peer.hostname),
      out,
      fetcher: gateFetcher(peers),
    });

    expect(assembled.problems).toEqual([]);
    expect(assembled.sessionId).toBe(started.sessionId);
  }, 120_000);

  it('merges a part from every participant, each filed under the requester’s id', async () => {
    const out = await mkdtemp(join(tmpdir(), 'cohort-console-bundle-'));
    const assembled = await assembleBundle({
      hosts: peers.map((peer) => peer.hostname),
      sessionId: started.sessionId,
      out,
      fetcher: gateFetcher(peers),
    });

    expect(assembled.problems).toEqual([]);
    // Three parts, and every one of them with files in it: a node that had filed
    // this session's receipts under its own `COHORT_SESSION_ID` would serve a 404
    // for this id and arrive here as a part with nothing in it.
    expect(assembled.parts).toHaveLength(ORGANIZATIONS.length);
    for (const part of assembled.parts) expect(part.files).toBeGreaterThan(0);
    // Lab A is the proof the id travelled a second hop: the sponsor never asked
    // it anything — the Clinic brought it in while answering, and announced the
    // session it was answering.
    expect(assembled.parts.map((part) => part.host)).toContain(cohort.peer('lab-a').hostname);
  }, 120_000);

  it('carries the signed session document the sponsor wrote for it', async () => {
    const out = await mkdtemp(join(tmpdir(), 'cohort-console-bundle-'));
    await assembleBundle({
      hosts: peers.map((peer) => peer.hostname),
      sessionId: started.sessionId,
      out,
      fetcher: gateFetcher(peers),
    });

    // `sessions/<id>.json` is in the merged directory because it is in the
    // sponsor's manifest, and the hash it was fetched against is the sponsor's
    // own. What a reader does with it — check the signature against the signing
    // key `identity/<org>.json` lists — is the same routine as for the settings
    // document beside it.
    const { readFile } = await import('node:fs/promises');
    const signed = JSON.parse(await readFile(join(out, 'sessions', `${started.sessionId}.json`), 'utf8')) as {
      session: { sessionId: string; parametersHash: string };
    };

    expect(signed.session.sessionId).toBe(started.sessionId);
    expect(signed.session.parametersHash).toBe(started.parametersHash);
  }, 120_000);
});

/** The one thing a local run cannot do: reach a public hostname. */
function gateFetcher(peers: readonly Peer[]): typeof fetch {
  return async (input, init) => {
    const requested = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
    const peer = peers.find((candidate) => candidate.hostname === requested.hostname);
    if (peer === undefined) throw new Error(`${requested.hostname} is not a node of this cohort`);
    return await fetch(`${peer.gateOrigin}${requested.pathname}${requested.search}`, init);
  };
}
