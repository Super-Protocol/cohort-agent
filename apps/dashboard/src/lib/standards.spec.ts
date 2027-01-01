import type { NodeFacts } from '@cohort-agent/schemas';
import { describe, expect, it } from 'vitest';

import { operator } from '@/copy/operator';
import { since, standardFactsOf } from '@/lib/standards';

/**
 * The seam between a fact the node serves and a line a person reads (SUP-1387).
 *
 * Every assertion here is one of two claims, and they are the two the standards
 * table exists to make good on:
 *
 * 1. **Nothing is invented.** A `null` from the node is a row with no facts; an
 *    absent field drops its line and keeps the rest. There is no default in the
 *    projection, so there is none on the screen.
 * 2. **The words are the dashboard's.** The node serves `tools: [...]` and
 *    `receipts: 412`; `3 tools` and `412 receipts` are composed here, out of
 *    `copy/operator.ts`, which is what keeps English out of the measured node
 *    image (SUP-1292).
 */
const CLINIC: NodeFacts = {
  version: '1',
  observedAt: '2026-12-31T11:00:00.000Z',
  standards: {
    cedar: {
      engineVersion: '4.16.0',
      languageVersion: '4.6.0',
      policyHash: `sha256/${'b907e4c1'}${'A'.repeat(35)}`,
      generation: 4,
    },
    rats: {
      evidenceDigest: '45ef61b522120f996faeeacf7f8308650dbd39b27acbce1a116da63f72868942',
      cloud: 'recording-cloud-2',
      cloudBuild: 'api-6d36444',
      lastObservedBy: { hostname: 'pharma.conf-apps.superprotocol.dev', at: '2026-12-31T09:00:00.000Z' },
    },
    oauth: {
      profile: 'task-bound-jwt-holder-of-key',
      specification: 'draft-ietf-wimse-workload-creds-02',
      issuer: 'https://cohort-rec-clinic-idp.conf-apps.superprotocol.dev/realms/clinic',
      clientId: 'cohort-agent',
    },
    otel: { sdkVersion: '2.12.0', receiptKeyKid: 'zF7Qd1aKk3', receipts: 412 },
    mcp: {
      server: 'cohort-agent-records',
      serverVersion: '0.1.0',
      sdkVersion: '1.32.3',
      tools: ['search_notes', 'read_note', 'list_cohort_candidates'],
    },
    a2a: {
      sdkVersion: '1.3.0',
      protocolVersion: '0.3.0',
      agentCardUrl: 'https://clinic.conf-apps.superprotocol.dev/.well-known/agent-card.json',
      schemas: ['CohortCriteria', 'LabRequest', 'PsiRound', 'CohortResult'],
    },
    spiffe: {
      spiffeId: 'spiffe://clinic.conf-apps.superprotocol.dev/cohort-agent/node/45ef61b52212',
      instance: 'i-01',
    },
    guardrails: null,
  },
};

const NOW = new Date('2026-12-31T11:00:00.000Z');

/**
 * The hair space `shorten()` groups an identifier's digits with (U+200A).
 *
 * Spelled out here rather than imported, because what these cases are asserting
 * is that a hash on this table is grouped **the way every other identifier on
 * this product is** — the header, the node card and the passport show literally
 * the same string, which is what lets a reader match them by eye
 * (`lib/identifiers.ts`).
 */
const HAIR = '\u200a';

const rowOf = (document: NodeFacts, id: keyof NodeFacts['standards']) => {
  const row = standardFactsOf(document, NOW).find((candidate) => candidate.id === id);
  expect(row, id).toBeDefined();
  return row;
};

describe('the standards table, as the node feeds it', () => {
  it('has a row for every standard the chips name, so the two cannot disagree', () => {
    const rows = standardFactsOf(CLINIC, NOW);

    expect(rows.map((row) => row.id).sort()).toEqual(Object.keys(operator.standards).sort());
    // Each row's words are the chip's own: one definition, two places.
    for (const row of rows) expect(operator.standards[row.id]).toBeDefined();
  });

  it('reads Cedar out as the engine, the language, the hash and the generation', () => {
    expect(rowOf(CLINIC, 'cedar')?.facts).toEqual([
      '@cedar-policy/cedar-wasm 4.16.0',
      'Cedar language 4.6.0',
      `meaning hash b907${HAIR}e4c1`,
      'generation 4',
    ]);
  });

  it('says who last read this node’s evidence, and how long ago', () => {
    expect(rowOf(CLINIC, 'rats')?.facts).toEqual([
      'cloud recording-cloud-2, API build api-6d36444',
      `evidence 45ef${HAIR}61b5${HAIR}2212`,
      'last observed by pharma.conf-apps.superprotocol.dev, 2 h ago',
    ]);
  });

  it('counts the tools, the receipts and the schemas in words', () => {
    expect(rowOf(CLINIC, 'mcp')?.facts).toEqual([
      'cohort-agent-records',
      '@modelcontextprotocol/sdk 1.32.3',
      '3 tools',
    ]);
    expect(rowOf(CLINIC, 'otel')?.facts).toContain('412 receipts');
    expect(rowOf(CLINIC, 'a2a')?.facts).toContain('4 message schemas');
  });

  it('shows the issuer without its scheme, which is how a reader checks a realm', () => {
    expect(rowOf(CLINIC, 'oauth')?.facts).toEqual([
      'Task-bound JWT, holder-of-key',
      'compatible with draft-ietf-wimse-workload-creds-02',
      'issuer cohort-rec-clinic-idp.conf-apps.superprotocol.dev/realms/clinic',
      'client cohort-agent',
    ]);
  });

  it('shows the SPIFFE id whole, because it is the Cedar principal', () => {
    expect(rowOf(CLINIC, 'spiffe')?.facts).toEqual([
      'spiffe://clinic.conf-apps.superprotocol.dev/cohort-agent/node/45ef61b52212',
      'instance i-01',
    ]);
  });

  it('reads the rails as the node reports them, and leaves the last outcome to the receipts', () => {
    const withRails: NodeFacts = {
      ...CLINIC,
      standards: {
        ...CLINIC.standards,
        guardrails: { version: '0.25.0', configHash: `sha256/${'5c1ab83f'}${'c'.repeat(35)}`, lastOutcome: 'blocked' },
      },
    };

    // What the deployment runs, and not what the last completion did: a rails
    // outcome is a receipt, read where a run is read.
    expect(rowOf(withRails, 'guardrails')?.facts).toEqual(['NeMo Guardrails 0.25.0', `config 5c1a${HAIR}b83f`]);
  });

  describe('a standard this deployment does not run', () => {
    it('has no facts at all, which the page draws as "not in this deployment"', () => {
      expect(rowOf(CLINIC, 'guardrails')?.facts).toBeNull();
    });

    it('is still a row, so the table is the whole set on every deployment', () => {
      const bare: NodeFacts = {
        ...CLINIC,
        standards: Object.fromEntries(Object.keys(CLINIC.standards).map((id) => [id, null])) as NodeFacts['standards'],
      };
      const rows = standardFactsOf(bare, NOW);

      expect(rows).toHaveLength(Object.keys(operator.standards).length);
      expect(rows.every((row) => row.facts === null)).toBe(true);
    });
  });

  describe('a fact the node could not establish', () => {
    it('drops its own line and keeps every other one', () => {
      const unresolved: NodeFacts = {
        ...CLINIC,
        standards: {
          ...CLINIC.standards,
          cedar: { languageVersion: '4.6.0', policyHash: CLINIC.standards.cedar?.policyHash ?? '' },
          mcp: { server: 'cohort-agent-records', tools: [] },
        },
      };

      expect(rowOf(unresolved, 'cedar')?.facts).toEqual(['Cedar language 4.6.0', `meaning hash b907${HAIR}e4c1`]);
      // A server with no tools says so in words rather than showing `0`.
      expect(rowOf(unresolved, 'mcp')?.facts).toEqual(['cohort-agent-records', 'no tool']);
    });

    it('keeps the passport half of OAuth where the pack names no provider', () => {
      const readOnly: NodeFacts = {
        ...CLINIC,
        standards: {
          ...CLINIC.standards,
          oauth: { profile: 'task-bound-jwt-holder-of-key', specification: 'draft-ietf-wimse-workload-creds-02' },
        },
      };

      expect(rowOf(readOnly, 'oauth')?.facts).toEqual([
        'Task-bound JWT, holder-of-key',
        'compatible with draft-ietf-wimse-workload-creds-02',
      ]);
    });

    it('shows a profile it has no words for as the node spelled it', () => {
      const future: NodeFacts = {
        ...CLINIC,
        standards: {
          ...CLINIC.standards,
          oauth: { profile: 'something-newer', specification: 'draft-ietf-wimse-workload-creds-03' },
        },
      };

      expect(rowOf(future, 'oauth')?.facts?.[0]).toBe('something-newer');
    });
  });

  describe('where each standard acts', () => {
    it('links only to screens this release serves, and names them after the screen', () => {
      const rows = standardFactsOf(CLINIC, NOW);
      const linked = Object.fromEntries(rows.filter((row) => row.href !== undefined).map((row) => [row.id, row.href]));

      expect(linked).toEqual({
        cedar: '/console',
        a2a: '/sessions',
        rats: '/console/peers',
        otel: '/receipts',
      });
      /* `rats` had `/console#peers` until SUP-1400 — the fragment the read-only
         console's peer table answers to. A deployment with an identity provider
         has the boundary editor on that path and no peer table on it, so the
         fragment named an element the screen does not have and the row drew no
         link at all. SUP-1419 gave it somewhere to go: `/console/peers` is where
         an inspection's four checks are read, which is what this row is about. */
      expect(rows.find((row) => row.id === 'rats')?.where).toBe('peers');
      // The rest have nowhere to go yet and draw no link rather than a control
      // that does nothing (SUP-1344).
      for (const row of rows.filter((candidate) => candidate.href === undefined)) {
        expect(row.where, row.id).toBeUndefined();
      }
    });
  });
});

describe('how long ago the node’s instant was', () => {
  it('is coarse, and never negative on a clock that runs ahead of the node', () => {
    const at = (iso: string) => since(iso, NOW);

    expect(at('2026-12-31T11:00:30.000Z')).toBe(operator.since.now);
    expect(at('2026-12-31T11:05:00.000Z')).toBe(operator.since.now);
    expect(at('2026-12-31T10:58:00.000Z')).toBe('2 min ago');
    expect(at('2026-12-31T08:00:00.000Z')).toBe('3 h ago');
    expect(at('2026-12-28T11:00:00.000Z')).toBe('3 d ago');
    expect(at('not a date')).toBe(operator.since.now);
  });
});
