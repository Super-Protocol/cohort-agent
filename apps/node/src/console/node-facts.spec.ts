import { STANDARD_IDS } from '@cohort-agent/schemas';
import { describe, expect, it } from 'vitest';

import { type FactSources, nodeFactsOf } from './node-facts.js';

/**
 * The standards projection (ADR-010 §9, SUP-1387).
 *
 * The endpoint's shape is the schema's business and the gathering is the
 * service's; what is under test here is the only thing either of them could get
 * wrong invisibly: **which fact is absent on which deployment, and what the
 * document says instead of filling it in**. A standards table that listed a
 * library this Pod does not contain would be marketing on an evidence screen, so
 * every `null` below is a row that will read "not in this deployment" and show
 * nothing else.
 */
const CLINIC: FactSources = {
  libraries: { cedar: '4.16.0', otel: '2.12.0', a2a: '1.3.0', mcp: '1.32.3' },
  pack: {
    hostname: 'clinic.conf-apps.superprotocol.dev',
    evidenceDigest: '45ef61b522120f996faeeacf7f8308650dbd39b27acbce1a116da63f72868942',
    cloud: 'recording-cloud-2',
    cloudBuild: 'api-6d36444',
    identityProvider: {
      issuer: 'https://cohort-rec-clinic-idp.conf-apps.superprotocol.dev/realms/clinic',
      clientId: 'cohort-agent',
    },
  },
  policy: { hash: 'sha256/b907e4c1AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', cedarLangVersion: '4.6.0' },
  identity: {
    spiffeId: 'spiffe://clinic.conf-apps.superprotocol.dev/cohort-agent/node/45ef61b52212',
    instance: 'i-01',
  },
  receipts: { keyKid: 'zF7Qd1aKk3', count: 412 },
  records: { server: 'cohort-agent-records', serverVersion: '0.1.0', tools: ['search_notes', 'read_note'] },
  lastObservedBy: { hostname: 'pharma.conf-apps.superprotocol.dev', at: new Date('2026-12-31T09:11:00Z') },
  guardrails: null,
};

const AT = new Date('2026-12-31T11:00:00Z');

describe('the standards facts a node serves about itself', () => {
  it('answers for every standard the console knows, because the table and the chips share one set', () => {
    const facts = nodeFactsOf(CLINIC, AT);

    expect(Object.keys(facts.standards).sort()).toEqual([...STANDARD_IDS].sort());
    expect(facts.version).toBe('1');
    expect(facts.observedAt).toBe('2026-12-31T11:00:00.000Z');
  });

  it('reads Cedar off the set in force and the engine this process loaded', () => {
    expect(nodeFactsOf(CLINIC, AT).standards.cedar).toEqual({
      engineVersion: '4.16.0',
      languageVersion: '4.6.0',
      policyHash: CLINIC.policy?.hash,
    });
  });

  it('says what the pack declares about this node’s evidence, and who last checked it', () => {
    expect(nodeFactsOf(CLINIC, AT).standards.rats).toEqual({
      evidenceDigest: CLINIC.pack.evidenceDigest,
      cloud: 'recording-cloud-2',
      cloudBuild: 'api-6d36444',
      lastObservedBy: { hostname: 'pharma.conf-apps.superprotocol.dev', at: '2026-12-31T09:11:00.000Z' },
    });
  });

  it('names the passport profile and the draft it is compatible with, never "implements WIMSE"', () => {
    const oauth = nodeFactsOf(CLINIC, AT).standards.oauth;

    expect(oauth).toMatchObject({
      profile: 'task-bound-jwt-holder-of-key',
      specification: 'draft-ietf-wimse-workload-creds-02',
      clientId: 'cohort-agent',
    });
  });

  it('serves the receipt key and the number of receipts, not a rendered count', () => {
    expect(nodeFactsOf(CLINIC, AT).standards.otel).toEqual({
      sdkVersion: '2.12.0',
      receiptKeyKid: 'zF7Qd1aKk3',
      receipts: 412,
    });
  });

  it('serves the records server as it identified itself, with the client’s own SDK version', () => {
    expect(nodeFactsOf(CLINIC, AT).standards.mcp).toEqual({
      server: 'cohort-agent-records',
      serverVersion: '0.1.0',
      sdkVersion: '1.32.3',
      tools: ['search_notes', 'read_note'],
    });
  });

  it('points at the Agent Card on this node’s own hostname and lists the schemas it accepts', () => {
    expect(nodeFactsOf(CLINIC, AT).standards.a2a).toEqual({
      sdkVersion: '1.3.0',
      protocolVersion: '0.3.0',
      agentCardUrl: 'https://clinic.conf-apps.superprotocol.dev/.well-known/agent-card.json',
      schemas: ['CohortCriteria', 'LabRequest', 'PsiRound', 'CohortResult'],
    });
  });

  it('serves the stable SPIFFE id and this process’s instance beside it', () => {
    expect(nodeFactsOf(CLINIC, AT).standards.spiffe).toEqual({
      spiffeId: 'spiffe://clinic.conf-apps.superprotocol.dev/cohort-agent/node/45ef61b52212',
      instance: 'i-01',
    });
  });

  it('serves the rails the service loaded, as it reports them', () => {
    const withRails: FactSources = {
      ...CLINIC,
      guardrails: { version: '0.25.0', configHash: `sha256/${'c'.repeat(43)}`, lastOutcome: 'passed' },
    };

    // Verbatim from `GuardrailsService.facts`, which recomputed the hash of the
    // mounted configuration at start-up and refused to start on a mismatch
    // (SUP-1394): a version here is a version this Pod is running.
    expect(nodeFactsOf(withRails, AT).standards.guardrails).toEqual({
      version: '0.25.0',
      configHash: `sha256/${'c'.repeat(43)}`,
      lastOutcome: 'passed',
    });
  });

  describe('a fact this deployment does not have', () => {
    it('is null for a deployment whose pack signs no rails, so that row says so', () => {
      expect(nodeFactsOf(CLINIC, AT).standards.guardrails).toBeNull();
    });

    it('is null for a laboratory with no records server, rather than an empty tool list', () => {
      const laboratory: FactSources = { ...CLINIC, records: null };

      expect(nodeFactsOf(laboratory, AT).standards.mcp).toBeNull();
    });

    it('is null for a node that has loaded no signed set: there is no hash to show', () => {
      const starting: FactSources = { ...CLINIC, policy: null };

      expect(nodeFactsOf(starting, AT).standards.cedar).toBeNull();
    });

    it('leaves the version out and keeps the rest where a library manifest could not be read', () => {
      const unresolved: FactSources = {
        ...CLINIC,
        libraries: { cedar: null, otel: null, a2a: null, mcp: null },
      };
      const { standards } = nodeFactsOf(unresolved, AT);

      // Absent, not `null` and not a default: the row shows the facts it has.
      expect(standards.cedar).not.toHaveProperty('engineVersion');
      expect(standards.cedar).toMatchObject({ languageVersion: '4.6.0' });
      expect(standards.otel).not.toHaveProperty('sdkVersion');
      expect(standards.a2a).not.toHaveProperty('sdkVersion');
      expect(standards.mcp).not.toHaveProperty('sdkVersion');
      expect(standards.mcp).toMatchObject({ server: 'cohort-agent-records' });
    });

    it('keeps the passport half of OAuth on a deployment with no identity provider', () => {
      const readOnly: FactSources = { ...CLINIC, pack: { ...CLINIC.pack, identityProvider: null } };
      const oauth = nodeFactsOf(readOnly, AT).standards.oauth;

      // ADR-009's deployment: the passport is this node's own and holds; the
      // issuer and the client belong to a provider this one does not have.
      expect(oauth).toEqual({
        profile: 'task-bound-jwt-holder-of-key',
        specification: 'draft-ietf-wimse-workload-creds-02',
      });
    });

    it('leaves the observer out where no peer has handshaken this node yet', () => {
      const fresh: FactSources = { ...CLINIC, lastObservedBy: null };

      expect(nodeFactsOf(fresh, AT).standards.rats).not.toHaveProperty('lastObservedBy');
    });
  });
});
