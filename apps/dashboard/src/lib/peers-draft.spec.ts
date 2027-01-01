import type { ConsolePeer, ConsolePeers, PeerInspection, TrustChange } from '@cohort-agent/schemas';
import { describe, expect, it } from 'vitest';

import {
  addAndApprove,
  approvedPeersOf,
  approveVersion,
  evidenceOf,
  revokeVersion,
  trustGenerationsOf,
} from './peers-draft';

/**
 * The peers screen's own arithmetic (ADR-010 §4.4, SUP-1419).
 *
 * Every case here is a decision with a wrong answer whose wrongness is invisible
 * on a screenshot: a check coloured from the wrong field, a revoked peer filtered
 * off the screen an officer came to re-approve it on, and an `add` sent without
 * the `approve` that has to travel with it.
 */
const DIGEST = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);
const HASH = `sha256/${'A'.repeat(43)}`;

const peer: ConsolePeer = {
  organization: 'lab-a',
  displayName: 'Lab A',
  hostname: 'lab-a.conf-apps.superprotocol.dev',
  cloud: 'swarm-eu-west',
  cloudBuild: 'api-6d36444',
  approvedDigests: [DIGEST],
  open: { agreements: 2, sessions: 1 },
  source: 'applied',
  approvedBy: 'M. Halvorsen',
  approvedAt: '2026-12-19T11:04:00.000Z',
  receiptSpanId: '0c8714b3',
};

const page: ConsolePeers = {
  version: '1',
  observedAt: '2026-12-31T09:00:00.000Z',
  officerKid: 'A'.repeat(43),
  peers: [peer],
  proposals: [],
  generation: 3,
  editable: true,
};

const moment = (at: string): string => `moment(${at})`;

const inspection: PeerInspection = {
  version: '1',
  observedAt: '2026-12-31T09:00:00.000Z',
  hostname: peer.hostname,
  cloud: 'swarm-eu-west',
  cloudBuild: 'api-6d36444',
  approved: true,
  approvedDigests: [DIGEST],
  checks: [
    { id: 'evidence', outcome: 'pass' },
    { id: 'chain', outcome: 'pass' },
    { id: 'digest', outcome: 'pass' },
    { id: 'boundary', outcome: 'pending' },
  ],
  observedDigest: DIGEST,
  rootName: 'CN=swarm-eu-west-root',
  rootFingerprint: HASH,
  hardwareBound: true,
};

describe('what is in force', () => {
  it('carries every peer of the trust in force, with what is approved for each', () => {
    const [row] = approvedPeersOf(page, moment);

    expect(row).toMatchObject({
      name: 'Lab A',
      organization: 'lab-a',
      hostname: peer.hostname,
      versions: [DIGEST],
      source: 'applied',
      approvedBy: 'M. Halvorsen',
      approvedWhen: 'moment(2026-12-19T11:04:00.000Z)',
      open: { agreements: 2, sessions: 1 },
    });
  });

  /* The case this projection exists for: the trust section keeps the entry and
     drops the digests, which is what makes the next handshake BLOCKED at the
     digest stage rather than an ERROR about a pack somebody half-filled. A screen
     that filtered it out would hide the peer an officer came to re-approve. */
  it('keeps a peer whose every version an officer withdrew, with no version against it', () => {
    const revoked: ConsolePeers = {
      ...page,
      peers: [{ ...peer, approvedDigests: [], approvedBy: undefined, approvedAt: undefined }],
    };

    const [row] = approvedPeersOf(revoked, moment);
    expect(row?.versions).toEqual([]);
    expect(row?.hostname).toBe(peer.hostname);
    // Nothing is invented where the node served nothing: a peer with no approval
    // in force has nobody to name and no date to print.
    expect(row?.approvedBy).toBeUndefined();
    expect(row?.approvedWhen).toBeUndefined();
  });

  it('keeps two builds of one host as two versions of one row', () => {
    const both: ConsolePeers = { ...page, peers: [{ ...peer, approvedDigests: [DIGEST, OTHER] }] };

    expect(approvedPeersOf(both, moment)).toHaveLength(1);
    expect(approvedPeersOf(both, moment)[0]?.versions).toEqual([DIGEST, OTHER]);
  });
});

describe('an inspection', () => {
  it('carries the node’s four verdicts through, in protocol order', () => {
    expect(evidenceOf(inspection).checks).toEqual(['pass', 'pass', 'pass', 'pending']);
  });

  it('keeps the node’s own sentence behind each check it refused at', () => {
    const refused = evidenceOf({
      ...inspection,
      checks: [
        { id: 'evidence', outcome: 'pass' },
        { id: 'chain', outcome: 'fail', reason: 'pack.no-root-for-cloud', detail: 'no root for swarm-ap-south' },
        { id: 'digest', outcome: 'pending' },
        { id: 'boundary', outcome: 'pending' },
      ],
    });

    expect(refused.checks).toEqual(['pass', 'fail', 'pending', 'pending']);
    expect(refused.details.chain).toBe('no root for swarm-ap-south');
  });

  /* Three answers and not two. The node names a root only for evidence that
     verified, so its absence is *two* facts: "we have not pinned one for this
     cloud", which the import beside the card answers, and a verification that
     stopped before the root was reached — a stale bundle, a host that did not
     answer — which it does not. A boolean collapsed them, and the card then told
     an officer to import a root for a cloud whose root is already pinned. */
  it('reads “we pinned this root” off the root the node named', () => {
    expect(evidenceOf(inspection).root).toBe('pinned');
  });

  it('says the root is missing only where the node said so', () => {
    const unpinned = evidenceOf({
      ...inspection,
      rootFingerprint: undefined,
      rootName: undefined,
      checks: [
        { id: 'evidence', outcome: 'pass' },
        { id: 'chain', outcome: 'fail', reason: 'pack.no-root-for-cloud', detail: 'no root for swarm-ap-south' },
        { id: 'digest', outcome: 'pending' },
        { id: 'boundary', outcome: 'pending' },
      ],
    });

    expect(unpinned.root).toBe('missing');
  });

  it('says nothing about the root where the verification never reached it', () => {
    const stale = evidenceOf({
      ...inspection,
      rootFingerprint: undefined,
      rootName: undefined,
      observedDigest: undefined,
      checks: [
        { id: 'evidence', outcome: 'fail', reason: 'evidence.stale', detail: 'published 9 days ago' },
        { id: 'chain', outcome: 'pending' },
        { id: 'digest', outcome: 'pending' },
        { id: 'boundary', outcome: 'pending' },
      ],
    });

    expect(stale.root).toBe('unknown');
  });

  it('reads the keys the host published, in the order the card reads them out', () => {
    const withIdentity = evidenceOf({
      ...inspection,
      identity: {
        spiffeId: 'spiffe://cohort.superprotocol.dev/organization/lab-a/agent',
        keys: {
          identity: { kid: 'one' },
          receipt: { kid: 'two' },
          signing: { kid: 'three' },
          retiredSigning: [{ kid: 'four' }],
        },
      },
    });

    expect(withIdentity.keys).toEqual([
      { use: 'identity', kid: 'one' },
      { use: 'receipt', kid: 'two' },
      { use: 'signing', kid: 'three' },
      { use: 'retired', kid: 'four' },
    ]);
    expect(withIdentity.spiffeId).toBe('spiffe://cohort.superprotocol.dev/organization/lab-a/agent');
  });

  /* The document is the **host's** and arrives as a loose object. A shape this
     console does not recognise yields no keys rather than a key it made up — and
     a host that served no document at all is the refusal beside the card. */
  it('yields no keys for a document it cannot read, and invents none', () => {
    expect(evidenceOf({ ...inspection, identity: { keys: 'not an object' } }).keys).toEqual([]);
    expect(evidenceOf(inspection).keys).toEqual([]);
    expect(evidenceOf(inspection).spiffeId).toBeUndefined();
  });
});

describe('the change history', () => {
  const entry = (over: Partial<TrustChange>): TrustChange => ({
    generation: 2,
    at: '2026-12-19T11:04:00.000Z',
    trustHash: HASH,
    previousHash: HASH,
    signerKid: 'A'.repeat(43),
    actor: { subjectHash: `sha256/${'B'.repeat(43)}`, role: 'officer', tokenHash: HASH, issuer: 'https://idp.test' },
    ...over,
  });

  it('names the generation in force and the anchor nobody applied', () => {
    const rows = trustGenerationsOf(
      [entry({ generation: 2 }), { generation: 0, at: entry({}).at, trustHash: HASH, signerKid: 'A'.repeat(43) }],
      2,
      { moved: () => 'moved', moment },
    );

    expect(rows[0]).toMatchObject({ generation: 2, current: true, role: 'officer' });
    expect(rows[1]).toMatchObject({ generation: 0, anchored: true });
    expect(rows[1]?.current).toBeUndefined();
  });

  /* `appliedBy` comes from the private store, and a deployment that has lost it —
     a restore, a state volume from another organization — has the published half
     and no name. The twelve characters of the subject hash are what the receipt
     actually carries (§2.3), so the row shows that rather than `unknown`. */
  it('falls back to the subject hash the published record carries', () => {
    const [named] = trustGenerationsOf([entry({ appliedBy: 'M. Halvorsen' })], 2, { moved: () => '', moment });
    const [hashed] = trustGenerationsOf([entry({})], 2, { moved: () => '', moment });

    expect(named?.who).toBe('M. Halvorsen');
    expect(hashed?.who).toBe('B'.repeat(12));
  });
});

describe('what is applied', () => {
  /* One apply, one generation, one receipt, and a peer that is either askable or
     absent. An `add` with no `approve` beside it leaves a peer whose first
     handshake is `pack.no-approved-digests` — an ERROR about a misconfigured
     deployment rather than a decision about the peer (ADR-010 §4a item 4). */
  it('sends the add and the approve for one host in one change', () => {
    const change = addAndApprove({
      hostname: 'lab-e.conf-apps.superprotocol.dev',
      organization: 'lab-e',
      displayName: 'Laboratory E',
      cloud: 'swarm-ap-south',
      cloudBuild: 'api-7a1f003',
      listingVersion: 'v0.2.1',
      digest: DIGEST.toUpperCase(),
      baseGeneration: 3,
      reason: 'Laboratory E joined the cohort',
    });

    expect(change.add?.hostname).toBe('lab-e.conf-apps.superprotocol.dev');
    expect(change.approve?.hostname).toBe('lab-e.conf-apps.superprotocol.dev');
    expect(change.approve?.cloudBuild).toBe('api-7a1f003');
    expect(change.baseGeneration).toBe(3);
    // A digest is lower-case hex in the signed section; the node refuses anything
    // else, so the one place that can have it wrong is fixed here.
    expect(change.approve?.digest).toBe(DIGEST);
  });

  it('approves a version of a host the trust in force already names, and adds nothing', () => {
    const change = approveVersion({
      hostname: peer.hostname,
      cloudBuild: peer.cloudBuild,
      listingVersion: 'v0.2.1',
      digest: DIGEST,
      baseGeneration: 3,
      reason: 'the patched build',
    });

    expect(change.add).toBeUndefined();
    expect(change.approve?.digest).toBe(DIGEST);
  });

  it('revokes one version and never the whole peer, because that is what the control is beside', () => {
    const change = revokeVersion({ hostname: peer.hostname, digest: OTHER, baseGeneration: 3, reason: 'withdrawn' });

    expect(change.revoke).toEqual({ hostname: peer.hostname, digest: OTHER });
    expect(change.approve).toBeUndefined();
    expect(change.add).toBeUndefined();
  });
});
