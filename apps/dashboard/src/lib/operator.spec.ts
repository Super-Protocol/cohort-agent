import { describe, expect, it } from 'vitest';

import { checksOfEvidence, may, type PeerEvidence } from './operator';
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
});
