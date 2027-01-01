import { createHash, X509Certificate } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { SPAN } from '@cohort-agent/receipts';
import type { HandshakeDecision } from '@cohort-agent/schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { SessionRecorders } from '../receipts/session-recorders.service.js';
import { CLINIC_PROPOSAL, Cohort, type Peer } from '../testing/index.js';

/**
 * A peer that only ever called **in** is still re-checkable offline (SUP-1453).
 *
 * The arc this is about is the one the `0.2.4` recording stand cut short: Pharma
 * asked the Clinic, the Clinic admitted it, and the Clinic then could not gather
 * from a laboratory that had revoked it a moment earlier — so it never answered
 * Pharma and never verified Pharma on the way out. Its part of the session
 * published the identity it had observed of Pharma and none of the Deployment
 * Evidence behind it, and `verify --from` over that session read `INCOMPLETE`:
 *
 *     × pharma: evidence/pharma.bundle.json is not in the bundle, so its
 *       Deployment Evidence cannot be re-checked
 *
 * The sponsor whose question went unanswered is exactly the participant a reader
 * would want to check, and it was the one case the bundle could not support. So
 * the evidence is archived where the verdict was reached — inbound as well as
 * outbound.
 *
 * Nothing here drives the arc any further than the handshake: the driver is off,
 * the Clinic answers nothing, and that is the whole point. One real handshake
 * between two real pairs of containers, over a pinned TLS channel against a real
 * evidence bundle.
 */
describe('the Deployment Evidence of a caller a responder never calls back', () => {
  /** An id of the shape a node mints: `s-` and a ULID in Crockford base32. */
  const SESSION = 's-01MB8A2H4RJ65KC2T3CKZ9Z01M';

  let cohort: Cohort;
  let clinic: Peer;
  let pharma: Peer;
  let decision: HandshakeDecision;

  beforeAll(async () => {
    cohort = await Cohort.start(['pharma', 'clinic']);
    pharma = cohort.peer('pharma');
    clinic = cohort.peer('clinic');

    // Pharma's originating request, under a session Pharma is running: the
    // responder files its half under the id the hello carried (ADR-010 §5.1), and
    // that file is the one this suite reads.
    decision = await pharma.handshake.initiate({
      peerOrganization: 'clinic',
      datasetId: 'clinic-records',
      proposal: { ...CLINIC_PROPOSAL },
      requesterSessionId: SESSION,
    });
    expect(decision.outcome).toBe('ADMITTED');
  }, 120_000);

  afterAll(async () => {
    await cohort?.stop();
  });

  /** The Clinic's own part of that session, on disk, as a reader would fetch it. */
  const clinicBundleDir = (): string => {
    const session = clinic.node.get(SessionRecorders).get(SESSION);
    expect(session).toBeDefined();
    return session?.bundle.bundleDir ?? '';
  };

  /**
   * The stem both halves of one observation are filed under: `pharma-` and the
   * first 12 hex of a digest of the bytes observed, so two parts of a merged
   * bundle that fetched Pharma minutes apart never contest one name.
   */
  const stem = (): string => {
    const [name] = readdirSync(join(clinicBundleDir(), 'evidence', 'observed')).sort();
    return (name ?? '').replace(/\.bundle\.json$|\.tls-leaf\.pem$/, '');
  };

  it('is archived under the session the caller named, beside the identity it observed', async () => {
    const archived = (await readdir(join(clinicBundleDir(), 'evidence', 'observed'))).sort();

    expect(archived).toEqual([
      expect.stringMatching(/^pharma-[0-9a-f]{12}\.bundle\.json$/),
      expect.stringMatching(/^pharma-[0-9a-f]{12}\.tls-leaf\.pem$/),
    ]);
    // The observation SUP-1424 added is still here: the two are different claims
    // and this fix adds one rather than replacing the other.
    expect(await readdir(join(clinicBundleDir(), 'identity', 'observed'))).toEqual([
      expect.stringMatching(/^pharma-[0-9a-f]{12}\.json$/),
    ]);
  });

  it('is the bundle Pharma’s host actually serves, not a summary of it', async () => {
    const archived = JSON.parse(
      await readFile(join(clinicBundleDir(), 'evidence', 'observed', `${stem()}.bundle.json`), 'utf8'),
    );

    // Byte-equal after parsing, because what `verify` re-checks is the JWS inside:
    // a gate that forwarded a digest instead would leave nothing to re-check.
    expect(archived).toEqual(JSON.parse(JSON.stringify(pharma.fake.bundle)));
  });

  it('carries the leaf the channel that fetched it was pinned to', async () => {
    const leafPem = await readFile(join(clinicBundleDir(), 'evidence', 'observed', `${stem()}.tls-leaf.pem`), 'utf8');
    const leaf = new X509Certificate(leafPem);

    // The binding `verify` re-checks: the evidence payload names the fingerprint of
    // the TLS leaf the host served it over, and the archived leaf has to be that
    // leaf. A pair that did not agree would be worse than an absent one.
    const payload = JSON.parse(
      Buffer.from(pharma.fake.bundle.jws.split('.')[1] ?? '', 'base64url').toString('utf8'),
    ) as { certFingerprint: string };
    expect(`sha256/${createHash('sha256').update(leaf.raw).digest('base64url')}`).toBe(payload.certFingerprint);
  });

  /**
   * The condition the bug needed: the Clinic reached a verdict on Pharma inbound
   * and never reached one outbound. Asserted rather than assumed, because a suite
   * in which the Clinic happened to call Pharma back would pass on the old code.
   */
  it('was reached inbound only — the Clinic never verified Pharma on the way out', () => {
    const receipts = clinic.node.get(SessionRecorders).get(SESSION)?.projection.receipts ?? [];

    // The session happened: the Clinic decided the exchange and admitted it.
    expect(receipts.map((receipt) => receipt.name)).toContain(SPAN.handshakeOutcome);
    // And it verified nothing outbound. `handshake.peer.*` is what this node's own
    // peer verifier writes; the gate's verification of an inbound caller is the
    // gate's receipt and never enters this store, so an absence here is precisely
    // "no outbound verdict on Pharma was reached in this session".
    expect(receipts.filter((receipt) => receipt.name === SPAN.handshakePeerEvidence)).toEqual([]);
    expect(
      receipts.filter((receipt) => receipt.hostname === pharma.hostname && receipt.name.startsWith('handshake.peer.')),
    ).toEqual([]);
  });
});
