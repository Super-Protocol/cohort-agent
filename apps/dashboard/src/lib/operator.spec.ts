import { describe, expect, it } from 'vitest';

import {
  type Capability,
  checksOfEvidence,
  closesLine,
  type Identity,
  may,
  type PeerEvidence,
  REQUIRED,
  type Role,
  requiredRole,
  sessionStateOf,
  stepUpNeeded,
} from './operator';
import { CHECK_ORDER } from './room';

const fetched: PeerEvidence = {
  hostname: 'lab-d.conf-apps.superprotocol.dev',
  name: 'Lab D',
  cloud: 'eu-west',
  versionDigest: 'sha256:1111111111111111111111111111111111111111111111111111111111111111',
  boundaryHash: '0000111122223333444455556666777',
  evidenceFresh: true,
  hardwareGenuine: true,
  rootPinned: true,
};

const CAPABILITIES = Object.keys(REQUIRED) as Capability[];

describe('a fetch answers two of the four checks', () => {
  it('leaves the version and the boundary check unanswered, however good the evidence is', () => {
    const states = checksOfEvidence(fetched);
    expect(states).toEqual(['pass', 'pass', 'pending', 'pending']);
    // The third is this organization's own decision and has not been taken; the
    // fourth happens between two enclaves. Neither may ever read as passed on the
    // strength of a public fetch.
    expect(states[CHECK_ORDER.indexOf('digest')]).not.toBe('pass');
    expect(states[CHECK_ORDER.indexOf('boundary')]).not.toBe('pass');
  });

  it('fails the check the evidence itself failed, and still answers no more than two', () => {
    expect(checksOfEvidence({ ...fetched, evidenceFresh: false })).toEqual(['fail', 'pass', 'pending', 'pending']);
    expect(checksOfEvidence({ ...fetched, hardwareGenuine: false })).toEqual(['pass', 'fail', 'pending', 'pending']);
  });

  it('fails the hardware check when the root this evidence chains to is not pinned', () => {
    /* "Genuine confidential hardware" is the check that a proof chains to a root
       somebody pinned before the session. A host whose signer is hardware-bound
       but whose root this node has never pinned is exactly the case that check
       exists for, and ADR-010 item 6 keeps pinning a root off this console. */
    expect(checksOfEvidence({ ...fetched, rootPinned: false })).toEqual(['pass', 'fail', 'pending', 'pending']);
  });
});

describe('what each role may do (ADR-010 §1.4)', () => {
  it('gives the boundary, the peers and the organization to the officer alone', () => {
    for (const capability of ['boundary.apply', 'peers.apply', 'organization', 'keys.rotate'] as const) {
      expect(may('officer', capability)).toBe(true);
      expect(may('operator', capability)).toBe(false);
      expect(may('viewer', capability)).toBe(false);
    }
  });

  it('splits the agent settings the way the record does: endpoint officer, sampling operator', () => {
    expect(may('officer', 'model.endpoint')).toBe(true);
    expect(may('operator', 'model.endpoint')).toBe(false);
    expect(may('operator', 'model.sampling')).toBe(true);
    expect(may('viewer', 'model.sampling')).toBe(false);
  });

  it('gives sessions and the data source to the operator', () => {
    expect(may('operator', 'sessions.run')).toBe(true);
    expect(may('operator', 'data.source')).toBe(true);
  });

  it('gives the viewer nothing at all, whatever is added to the table', () => {
    for (const capability of CAPABILITIES) expect(may('viewer', capability)).toBe(false);
  });

  it('is a ladder: an officer may everything an operator may', () => {
    /* ADR-010 §1.4 is written as three nested rows. A capability an operator has
       and an officer has not would be a fourth role nobody designed. */
    for (const capability of CAPABILITIES) {
      if (may('operator', capability)) expect(may('officer', capability)).toBe(true);
    }
  });

  it('names the role a refused request needs, which is what the node answers 403 with', () => {
    expect(requiredRole('boundary.apply')).toBe('officer');
    expect(requiredRole('sessions.run')).toBe('operator');
    for (const capability of CAPABILITIES) {
      const role = requiredRole(capability);
      expect(may(role, capability)).toBe(true);
      // The role named is the *floor*: nobody below it may.
      const below: Record<Role, Role | undefined> = { officer: 'operator', operator: 'viewer', viewer: undefined };
      const lower = below[role];
      if (lower !== undefined) expect(may(lower, capability)).toBe(false);
    }
  });
});

const officer: Identity = {
  name: 'M. Halvorsen',
  role: 'officer',
  provider: 'Clinic ID',
  subjectHash: '9f2b7c10a4d6',
  authenticatedMinutesAgo: 2,
  expiresInMinutes: 4,
};

describe('a session that is running out', () => {
  it('warns inside five minutes and is expired at zero', () => {
    expect(sessionStateOf({ ...officer, expiresInMinutes: 30 })).toBe('active');
    expect(sessionStateOf({ ...officer, expiresInMinutes: 4 })).toBe('expiring');
    expect(sessionStateOf({ ...officer, expiresInMinutes: 0 })).toBe('expired');
    expect(sessionStateOf({ ...officer, expiresInMinutes: -1 })).toBe('expired');
  });
});

describe('stepping up before the node will sign (ADR-010 §6)', () => {
  it('asks an officer whose authentication is older than ten minutes', () => {
    expect(stepUpNeeded({ ...officer, authenticatedMinutesAgo: 2 }, 'boundary.apply')).toBe(false);
    expect(stepUpNeeded({ ...officer, authenticatedMinutesAgo: 11 }, 'boundary.apply')).toBe(true);
  });

  it('does not ask for a write that is not an officer write', () => {
    const operator: Identity = { ...officer, role: 'operator', authenticatedMinutesAgo: 90 };
    expect(stepUpNeeded(operator, 'sessions.run')).toBe(false);
  });

  it('does not ask somebody who may not do the thing at all', () => {
    /* A viewer at the boundary is the wrong person, not a stale one: offering
       them a re-authentication would be offering a control that cannot work
       however many times they use it. */
    const viewer: Identity = { ...officer, role: 'viewer', authenticatedMinutesAgo: 90 };
    expect(stepUpNeeded(viewer, 'boundary.apply')).toBe(false);
    expect(may(viewer.role, 'boundary.apply')).toBe(false);
  });
});

/**
 * The consequence sentence, which is the first thing on every confirmation.
 *
 * ADR-010 §4.2 is what makes it worth counting: applying closes the agreements
 * made under the set running now and stops the runs under them. The node counts
 * both (`wouldClose`, `open`); this is the sentence those numbers become, and
 * the none-form is a sentence too — a `0` on a confirmation screen is a reader
 * doing arithmetic at the moment they are deciding something.
 */
describe('what a change would close, as a sentence', () => {
  const template = 'Applying closes {agreements} and stops {sessions}.';
  const none = 'Nothing is open with any peer right now.';

  it('counts both, in the plural', () => {
    expect(closesLine({ agreements: 2, sessions: 1 }, template, none)).toBe(
      'Applying closes 2 open agreements and stops 1 running session.',
    );
  });

  it('writes one of each in the singular', () => {
    expect(closesLine({ agreements: 1, sessions: 1 }, template, none)).toBe(
      'Applying closes 1 open agreement and stops 1 running session.',
    );
  });

  it('keeps the sentence when one half is empty', () => {
    expect(closesLine({ agreements: 3, sessions: 0 }, template, none)).toBe(
      'Applying closes 3 open agreements and stops no run in flight.',
    );
  });

  it('says the none-sentence when nothing is open, and when the node did not say', () => {
    expect(closesLine({ agreements: 0, sessions: 0 }, template, none)).toBe(none);
    expect(closesLine(undefined, template, none)).toBe(none);
  });

  it('fills the values the caller passes, in both forms', () => {
    expect(
      closesLine(
        { agreements: 1, sessions: 0 },
        'Revoking closes {agreements} with {name}.',
        'Nothing is open with {name}.',
        { name: 'Lab A' },
      ),
    ).toBe('Revoking closes 1 open agreement with Lab A.');
    expect(closesLine(undefined, 'x {name}', 'Nothing is open with {name}.', { name: 'Lab A' })).toBe(
      'Nothing is open with Lab A.',
    );
  });
});
