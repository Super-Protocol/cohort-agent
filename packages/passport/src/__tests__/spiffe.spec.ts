import { describe, expect, it } from 'vitest';

import {
  isStableSpiffeId,
  isWorkloadSvid,
  parseWorkloadSvid,
  stableIdOf,
  stableSpiffeId,
  trustDomainOf,
  workloadSvid,
} from '../spiffe.js';
import { DIGEST } from './fixtures.js';

/**
 * The two forms of the identity scheme (ADR-005 item 1), and the line between them.
 *
 * The stable id has to be derivable from an organization pack, because it is the Cedar
 * principal and a principal absent from the entity store is admitted by a Cedar policy set that
 * never dereferences `principal.*` (measured, SUP-1240). The instance cannot be in it: it is
 * random per process start and no pack could carry it.
 */
describe('SPIFFE identities', () => {
  const stable = stableSpiffeId({ trustDomain: 'clinic.conf-apps.superprotocol.dev', evidenceDigest: DIGEST });

  it('derives the stable id from the trust domain and the first 12 hex of the digest', () => {
    expect(stable).toBe(`spiffe://clinic.conf-apps.superprotocol.dev/cohort-agent/node/${DIGEST.slice(0, 12)}`);
    expect(isStableSpiffeId(stable)).toBe(true);
    expect(isWorkloadSvid(stable)).toBe(false);
  });

  it('appends the instance for the workload SVID, and takes it off again', () => {
    const svid = workloadSvid(stable, 'i-07');
    expect(isWorkloadSvid(svid)).toBe(true);
    expect(stableIdOf(svid)).toBe(stable);
    expect(parseWorkloadSvid(svid)).toEqual({
      trustDomain: 'clinic.conf-apps.superprotocol.dev',
      component: 'node',
      digest12: DIGEST.slice(0, 12),
      instance: 'i-07',
    });
  });

  it('reads the trust domain out of either form, because that is the host a document is fetched from', () => {
    expect(trustDomainOf(stable)).toBe('clinic.conf-apps.superprotocol.dev');
    expect(trustDomainOf(workloadSvid(stable, 'i-07'))).toBe('clinic.conf-apps.superprotocol.dev');
    expect(trustDomainOf('not-an-id')).toBeNull();
  });

  it.each([
    ['a digest that is not 12 hex', 'spiffe://clinic.example/cohort-agent/node/zzzzzzzzzzzz/i-01'],
    ['another scheme', 'https://clinic.example/cohort-agent/node/45ef61b52212/i-01'],
    ['another application', 'spiffe://clinic.example/other-agent/node/45ef61b52212/i-01'],
    ['an upper-case trust domain', 'spiffe://Clinic.example/cohort-agent/node/45ef61b52212/i-01'],
    ['no instance', 'spiffe://clinic.example/cohort-agent/node/45ef61b52212'],
  ])('refuses %s as a workload SVID', (_label, id) => {
    expect(isWorkloadSvid(id)).toBe(false);
    expect(parseWorkloadSvid(id)).toBeNull();
  });
});
