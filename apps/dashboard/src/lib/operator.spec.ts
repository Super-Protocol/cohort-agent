import { describe, expect, it } from 'vitest';

import { checksOfEvidence, may, type PeerEvidence, plural } from './operator';
import { CHECK_ORDER } from './room';

const fetched: PeerEvidence = {
  hostname: 'lab-d.conf-apps.superprotocol.dev',
  name: 'Lab D',
  cloud: 'eu-west',
  versionDigest: 'sha256:1111111111111111111111111111111111111111111111111111111111111111',
  boundaryHash: '0000111122223333444455556666777',
  evidenceFresh: true,
  hardwareGenuine: true,
};

describe('a fetch answers two of the four checks', () => {
  it('leaves the version and the boundary check unanswered, however good the evidence is', () => {
    const states = checksOfEvidence(fetched);
    expect(states).toEqual(['pass', 'pass', 'pending', 'pending']);
    /* The third is this organization's own decision and has not been taken; the
       fourth happens between two enclaves. Neither may ever read as passed on
       the strength of a public fetch. */
    expect(states[CHECK_ORDER.indexOf('digest')]).not.toBe('pass');
    expect(states[CHECK_ORDER.indexOf('boundary')]).not.toBe('pass');
  });

  it('fails the check the evidence itself failed, and still answers no more than two', () => {
    expect(checksOfEvidence({ ...fetched, evidenceFresh: false })).toEqual(['fail', 'pass', 'pending', 'pending']);
    expect(checksOfEvidence({ ...fetched, hardwareGenuine: false })).toEqual(['pass', 'fail', 'pending', 'pending']);
  });
});

describe('what each role may do', () => {
  it('gives the boundary to the officer alone', () => {
    expect(may('officer', 'boundary')).toBe(true);
    expect(may('operator', 'boundary')).toBe(false);
    expect(may('viewer', 'boundary')).toBe(false);
  });

  it('gives sessions and sources to the operator, and nothing at all to the viewer', () => {
    expect(may('operator', 'sessions')).toBe(true);
    expect(may('operator', 'sources')).toBe(true);
    expect(may('operator', 'settings')).toBe(false);
    for (const capability of ['boundary', 'peers', 'sessions', 'sources', 'settings'] as const) {
      expect(may('viewer', capability)).toBe(false);
    }
  });

  /**
   * The split ADR-010 §5.2 and §5.3 make inside the agent's own settings, which
   * a table of five coarse capabilities could not say: how the agent samples is
   * the operator's, which model it may talk to at all is a trust decision.
   */
  it('splits the agent settings: sampling is the operator’s, the model endpoint is not', () => {
    expect(may('operator', 'sampling')).toBe(true);
    expect(may('operator', 'model')).toBe(false);
    expect(may('officer', 'model')).toBe(true);
    // An officer may do everything an operator may, or a role would have to be
    // changed to do a routine thing.
    expect(may('officer', 'sampling')).toBe(true);
  });

  it('keeps the organization and its identity provider for the officer', () => {
    expect(may('officer', 'organization')).toBe(true);
    expect(may('officer', 'identityProvider')).toBe(true);
    for (const capability of ['organization', 'identityProvider'] as const) {
      expect(may('operator', capability)).toBe(false);
      expect(may('viewer', capability)).toBe(false);
    }
  });

  it('gives the dataset binding to the operator, since the dataset itself is in the signed set', () => {
    expect(may('operator', 'dataSource')).toBe(true);
    expect(may('viewer', 'dataSource')).toBe(false);
  });
});

describe('a count that has to read as a sentence', () => {
  const agreements = { none: 'no open agreement', one: '1 open agreement', many: '{n} open agreements' };

  it('writes the three forms', () => {
    expect(plural(0, agreements)).toBe('no open agreement');
    expect(plural(1, agreements)).toBe('1 open agreement');
    expect(plural(2, agreements)).toBe('2 open agreements');
    expect(plural(11, agreements)).toBe('11 open agreements');
  });
});
