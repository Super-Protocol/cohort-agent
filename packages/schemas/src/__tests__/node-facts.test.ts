import { describe, expect, it } from 'vitest';

import { nodeFactsSchema, STANDARD_IDS } from '../console.js';

/**
 * The standards facts as a contract (ADR-010 §9, SUP-1387).
 *
 * Two claims, and both are what the Overview's table rests on rather than
 * anything about a particular node:
 *
 * 1. **Every standard is in the document, on every deployment.** The table and
 *    the contextual chips read one set of ids; a document that could leave one
 *    out would be a standard that exists as a chip and not as a row, which is
 *    exactly the drift the one canonical place was asked for.
 * 2. **An absent fact is `null` and never an empty object.** "This deployment
 *    does not run it" is a sentence the screen says; a fact-shaped value with
 *    nothing in it would be a row with a version-shaped hole in it.
 */
const FACTS = {
  version: '1',
  observedAt: '2026-12-31T11:00:00.000Z',
  standards: {
    cedar: { languageVersion: '4.7', policyHash: `sha256/${'A'.repeat(43)}` },
    rats: { evidenceDigest: 'a'.repeat(64), cloud: 'recording-cloud-2', cloudBuild: 'api-6d36444' },
    oauth: { profile: 'task-bound-jwt-holder-of-key', specification: 'draft-ietf-wimse-workload-creds-02' },
    otel: { receiptKeyKid: 'zF7Qd1aKk3', receipts: 0 },
    mcp: { server: 'cohort-agent-records', tools: [] },
    a2a: {
      protocolVersion: '0.3.0',
      agentCardUrl: 'https://clinic.conf-apps.superprotocol.dev/.well-known/agent-card.json',
      schemas: ['CohortCriteria'],
    },
    spiffe: {
      spiffeId: 'spiffe://clinic.conf-apps.superprotocol.dev/cohort-agent/node/45ef61b52212',
      instance: 'i-01',
    },
    /* SUP-1394's own `guardrailsFactsSchema`, which this document reuses rather
       than declaring a second shape for the same rails. `null` is the deployment
       whose pack signs none. */
    guardrails: null,
  },
};

describe('the standards facts document', () => {
  it('accepts a node that serves every standard', () => {
    expect(nodeFactsSchema.parse(FACTS).standards.guardrails).toBeNull();
  });

  it('accepts a deployment that has none of them, each as null', () => {
    const bare = {
      ...FACTS,
      standards: Object.fromEntries(STANDARD_IDS.map((id) => [id, null])),
    };

    expect(nodeFactsSchema.safeParse(bare).success).toBe(true);
  });

  it('refuses a document with a standard missing, whatever else is on it', () => {
    for (const id of STANDARD_IDS) {
      const { [id]: _dropped, ...rest } = FACTS.standards;

      expect(nodeFactsSchema.safeParse({ ...FACTS, standards: rest }).success, id).toBe(false);
    }
  });

  it('refuses a standard nobody has words for, rather than serving a row the UI cannot name', () => {
    const extra = { ...FACTS, standards: { ...FACTS.standards, quantum: { version: '1' } } };

    expect(nodeFactsSchema.safeParse(extra).success).toBe(false);
  });

  it('refuses a fact-shaped value with nothing in it', () => {
    const empty = { ...FACTS, standards: { ...FACTS.standards, mcp: {} } };

    expect(nodeFactsSchema.safeParse(empty).success).toBe(false);
  });

  it('takes the rails exactly as the guardrails service reports them', () => {
    const rails = { version: '0.25.0', configHash: `sha256/${'c'.repeat(43)}`, lastOutcome: 'passed' };
    const withRails = { ...FACTS, standards: { ...FACTS.standards, guardrails: rails } };

    expect(nodeFactsSchema.parse(withRails).standards.guardrails).toEqual(rails);
    // One shape for the rails, so the table cannot drift from `verify` (SUP-1394).
    expect(
      nodeFactsSchema.safeParse({
        ...FACTS,
        standards: { ...FACTS.standards, guardrails: { libraryVersion: '0.25.0', configHash: 'x' } },
      }).success,
    ).toBe(false);
  });
});
