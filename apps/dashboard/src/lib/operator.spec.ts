import { describe, expect, it } from 'vitest';

import {
  type Capability,
  checksOfEvidence,
  closesLine,
  type EditableBy,
  type Identity,
  may,
  mayChange,
  needsFreshAuthentication,
  type PeerEvidence,
  REQUIRED,
  type Role,
  requiredRole,
  roleForSection,
  sessionStateOf,
  stepUpForSection,
  stepUpNeeded,
} from './operator';
import { CHECK_ORDER } from './room';

const fetched: PeerEvidence = {
  hostname: 'lab-d.conf-apps.superprotocol.dev',
  cloud: 'swarm-eu-west',
  cloudBuild: 'api-6d36444',
  approved: false,
  approvedDigests: [],
  checks: ['pass', 'pass', 'pending', 'pending'],
  details: {},
  observedDigest: '1'.repeat(64),
  rootPinned: true,
  keys: [],
};

const CAPABILITIES = Object.keys(REQUIRED) as Capability[];

describe("the four checks of an inspection are the node's verdicts", () => {
  it('leaves the version and the boundary check unanswered, however good the evidence is', () => {
    const states = checksOfEvidence(fetched);
    expect(states).toEqual(['pass', 'pass', 'pending', 'pending']);
    // The third is this organization's own decision and has not been taken; the
    // fourth happens between two enclaves. Neither may ever read as passed on the
    // strength of a public fetch.
    expect(states[CHECK_ORDER.indexOf('digest')]).not.toBe('pass');
    expect(states[CHECK_ORDER.indexOf('boundary')]).not.toBe('pass');
  });

  it('colours the check the node refused at, and never one this screen picked', () => {
    /* The reason this is a pass-through and not a derivation: `chain` is red for
       an untrusted root, a certificate chain that does not build, a cloud nobody
       pinned a root for **and** a signer that is not bound to measured hardware,
       and only the node knows which. A console that recomputed the strip from the
       fields beside it would colour a different check than the node refused at —
       on the one screen where somebody decides whom to trust. */
    expect(checksOfEvidence({ ...fetched, checks: ['fail', 'pending', 'pending', 'pending'] })).toEqual([
      'fail',
      'pending',
      'pending',
      'pending',
    ]);
    expect(checksOfEvidence({ ...fetched, checks: ['pass', 'fail', 'pending', 'pending'] })).toEqual([
      'pass',
      'fail',
      'pending',
      'pending',
    ]);
  });

  it('pads a shorter answer with pending rather than leaving the strip a bar short', () => {
    // A node that reported three checks is a node this console does not recognise,
    // and a missing bar is a bar a reader would not know was missing.
    expect(checksOfEvidence({ ...fetched, checks: ['pass'] })).toEqual(['pass', 'pending', 'pending', 'pending']);
  });
});

describe('what each role may do (ADR-010 §1.4)', () => {
  it('gives the boundary, the peers and the key to the officer alone', () => {
    for (const capability of ['boundary.apply', 'peers.apply', 'keys.rotate'] as const) {
      expect(may('officer', capability)).toBe(true);
      expect(may('operator', capability)).toBe(false);
      expect(may('viewer', capability)).toBe(false);
    }
  });

  it('gives sessions to the operator', () => {
    expect(may('operator', 'sessions.run')).toBe(true);
    expect(may('viewer', 'sessions.run')).toBe(false);
  });

  /**
   * The archive is an officer's at both halves, and it used to be drawn as three
   * exports against a node that serves one route (SUP-1429).
   *
   * The `export.receipts` row said `operator`, which would have drawn an operator
   * a download the node answers 403 to — the dead control SUP-1344 removed, with a
   * role on it. The node's own reason for the floor is in
   * `console.controller.ts`: the archive is every document this deployment holds
   * in one file, and a surface a viewer could pull the whole sealed chain through
   * is wider than the pages it was taken from.
   */
  it('gives the whole archive to the officer, in both directions', () => {
    for (const capability of ['export.archive', 'export.private', 'import.set'] as const) {
      expect(requiredRole(capability)).toBe('officer');
      expect(may('operator', capability)).toBe(false);
    }
  });

  it('keeps no capability for an export route the node does not serve', () => {
    // One route, twice: `?includePrivate=true` and nothing else.
    expect(CAPABILITIES).not.toContain('export.receipts');
    expect(CAPABILITIES).not.toContain('export.state');
  });

  /**
   * The five settings sections are **not** in this table, and that is what
   * SUP-1405 changed.
   *
   * `GET /internal/console/settings` serves `editableBy`, so there is one answer
   * to "who may change this section" and the enforcement point owns it. A
   * capability here for one of them would be a second answer that can disagree
   * with the 403 — which is the dead control SUP-1344 removed, with a role on it.
   */
  it('keeps no capability for a settings section, because the node serves that table', () => {
    for (const section of ['organization', 'model.endpoint', 'model.sampling', 'data.source', 'identity.provider']) {
      expect(CAPABILITIES).not.toContain(section);
    }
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

/**
 * `editableBy` as the node serves it for the Clinic (`SECTION_ROLE`).
 *
 * A copy of the node's own table is fine *in a test*: what the test is for is
 * that nothing in `lib/operator.ts` has one.
 */
const SERVED: EditableBy = {
  organization: 'officer',
  'model.endpoint': 'officer',
  'model.sampling': 'operator',
  'data.source': 'operator',
  'identity.provider': 'officer',
};

describe('which settings section a role may change (ADR-010 appendix, served)', () => {
  it('splits the agent settings the way the record does: endpoint officer, sampling operator', () => {
    expect(mayChange('officer', 'model.endpoint', SERVED)).toBe(true);
    expect(mayChange('operator', 'model.endpoint', SERVED)).toBe(false);
    expect(mayChange('operator', 'model.sampling', SERVED)).toBe(true);
    expect(mayChange('viewer', 'model.sampling', SERVED)).toBe(false);
  });

  it('gives the data source to the operator and the organization to the officer', () => {
    expect(mayChange('operator', 'data.source', SERVED)).toBe(true);
    expect(mayChange('operator', 'organization', SERVED)).toBe(false);
    expect(mayChange('officer', 'organization', SERVED)).toBe(true);
  });

  it('gives the viewer nothing, whatever the node serves', () => {
    for (const section of Object.keys(SERVED) as (keyof typeof SERVED)[]) {
      expect(mayChange('viewer', section, SERVED)).toBe(false);
    }
  });

  it('is the same ladder: an officer may every section an operator may', () => {
    for (const section of Object.keys(SERVED) as (keyof typeof SERVED)[]) {
      if (mayChange('operator', section, SERVED)) expect(mayChange('officer', section, SERVED)).toBe(true);
    }
  });

  /**
   * The state a console with its own table could not reach, and the reason the
   * table is the node's: a section the document stops naming is a section nothing
   * on this surface may change, and there is then no role to put in a sentence.
   */
  it('draws no control, and names no role, for a section the node does not describe', () => {
    const { 'model.sampling': _withdrawn, ...withoutSampling } = SERVED;
    for (const role of ['officer', 'operator', 'viewer'] as const) {
      expect(mayChange(role, 'model.sampling', withoutSampling)).toBe(false);
    }
    expect(roleForSection('model.sampling', withoutSampling)).toBeUndefined();
    // And the sections it still names are untouched by the one it dropped.
    expect(mayChange('officer', 'model.endpoint', withoutSampling)).toBe(true);
  });

  it('names the role the node would answer 403 with', () => {
    expect(roleForSection('model.endpoint', SERVED)).toBe('officer');
    expect(roleForSection('data.source', SERVED)).toBe('operator');
  });
});

describe('the step-up an officer section needs (ADR-010 §6)', () => {
  const fresh: Identity = {
    name: 'M. Halvorsen',
    role: 'officer',
    provider: 'Clinic ID',
    subjectHash: '9f2b7c10a4d6',
    authenticatedMinutesAgo: 2,
    expiresInMinutes: 28,
  };

  it('asks an officer who authenticated more than ten minutes ago', () => {
    expect(stepUpForSection(fresh, 'model.endpoint', SERVED)).toBe(false);
    expect(stepUpForSection({ ...fresh, authenticatedMinutesAgo: 11 }, 'model.endpoint', SERVED)).toBe(true);
  });

  it('never asks it of an operator section, however old the authentication is', () => {
    /* The node only re-checks `auth_time` where the section needs an officer
       (`SettingsApplyService.#authorize`), so a console asking for it on the
       sampling numbers would be asking for something no refusal follows from. */
    expect(
      stepUpForSection({ ...fresh, role: 'operator', authenticatedMinutesAgo: 600 }, 'model.sampling', SERVED),
    ).toBe(false);
  });

  it('never offers it to somebody who may not change the section at all', () => {
    // That is the wrong person and not a stale authentication; `mayChange` says so.
    expect(stepUpForSection({ ...fresh, role: 'operator', authenticatedMinutesAgo: 600 }, 'organization', SERVED)).toBe(
      false,
    );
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

  /**
   * The published archive, which is the one officer capability with no step-up on
   * it (ADR-010 §3.7a).
   *
   * `GET /internal/console/export` carries `@RequiresRole('officer')` and no
   * `fresh`: an export authorizes nothing, and a step-up in front of reading
   * would be a step-up in front of reading. Asking for one would have sent an
   * officer back through the provider for a file the node would have served them.
   */
  it('does not ask for the archive, which the node serves an officer without one', () => {
    const stale: Identity = { ...officer, authenticatedMinutesAgo: 90 };
    expect(stepUpNeeded(stale, 'export.archive')).toBe(false);
    expect(needsFreshAuthentication('export.archive')).toBe(false);
  });

  /** The private store is a file of bearer credentials, and the import is a write. */
  it('asks for the private store and for the import', () => {
    const stale: Identity = { ...officer, authenticatedMinutesAgo: 11 };
    expect(stepUpNeeded(stale, 'export.private')).toBe(true);
    expect(stepUpNeeded(stale, 'import.set')).toBe(true);
  });

  /** Nothing the node checks `auth_time` on is below an officer. */
  it('asks only for officer capabilities', () => {
    for (const capability of CAPABILITIES) {
      if (needsFreshAuthentication(capability)) expect(requiredRole(capability)).toBe('officer');
    }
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
