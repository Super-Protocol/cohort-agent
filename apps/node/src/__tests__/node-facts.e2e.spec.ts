import type { IdentityDocument } from '@cohort-agent/peer-attestation';
import { TOOL_NAMES } from '@cohort-agent/records-mcp';
import type { ConsoleBoundary, NodeFacts, NodeSessionState } from '@cohort-agent/schemas';
import { STANDARD_IDS } from '@cohort-agent/schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CLINIC_DATASET, CLINIC_PROPOSAL, Cohort, hostnameOf } from '../testing/index.js';

/**
 * Every standards row, against the node that serves it (ADR-010 §9, SUP-1387).
 *
 * Denis asked that the standards this product is built on be visible in it, and
 * the CTO's answer was one table with **a live fact per row**. That promise is
 * only worth what this suite asserts: a node and a gate per organization, each a
 * Nest application listening on a real port (`Cohort.start` — one process, not
 * containers, so there is no image and no prune here), the committed
 * officer-signed pack, the real `records-mcp` over the real MCP transport, and
 * every value on the Overview traced back to the document, the receipt or the
 * installed package it came out of.
 *
 * What a process cannot answer is whether the **image** can still read those
 * versions: `pnpm deploy` prunes the tree it is built from, and a prune that went
 * one package too far would pass everything here. That is the node image's own
 * smoke in `ci.yml` (`.github/scripts/standards-in-image.mjs`), beside the PSI
 * one, which is there for the same reason (CTO review of PR #99).
 *
 * Three things it is here to catch, each of which has an obvious wrong answer a
 * table of logos would have given instead:
 *
 * 1. **A version nobody installed.** Every library version is read from the
 *    package this process loaded; a constant would pass a unit test for years
 *    after a bump.
 * 2. **A fact invented for a deployment that has none.** A laboratory with no
 *    records server, a pack with no model, a node with no identity provider:
 *    each is `null` or an absent field, never a default.
 * 3. **A sentence.** The node serves facts and the glossary serves words, so the
 *    document carries no English a reader would read — "4 tools" is composed by
 *    the dashboard out of `copy/operator.ts`.
 */
describe('the standards facts behind the Overview table', () => {
  let cohort: Cohort;

  beforeAll(async () => {
    // The clinic holds a dataset, so this Pod has the records server the `mcp`
    // row is about; the laboratory below deliberately has none.
    cohort = await Cohort.start(['pharma', 'clinic', 'lab-a'], { datasets: { clinic: CLINIC_DATASET } });
  }, 120_000);

  afterAll(async () => {
    await cohort?.stop();
  });

  const get = async <T>(organization: string, path: string): Promise<T> => {
    const response = await fetch(`${cohort.peer(organization).nodeOrigin}${path}`);
    expect(response.status, `${organization} ${path}`).toBe(200);
    return (await response.json()) as T;
  };

  const facts = (organization: string): Promise<NodeFacts> => get<NodeFacts>(organization, '/internal/console/facts');

  it('answers for all eight standards, so a chip cannot exist without a row', async () => {
    const document = await facts('clinic');

    expect(document.version).toBe('1');
    expect(Object.keys(document.standards).sort()).toEqual([...STANDARD_IDS].sort());
    expect(Date.parse(document.observedAt)).not.toBeNaN();
  });

  it('names the Cedar set this node is actually running', async () => {
    const [document, boundary] = await Promise.all([
      facts('clinic'),
      get<ConsoleBoundary>('clinic', '/internal/console/boundary'),
    ]);

    // The same meaning hash the boundary page serves and the receipts were taken
    // under: two answers to "which set is loaded" is the one thing this table
    // must not introduce.
    expect(document.standards.cedar?.policyHash).toBe(boundary.policy.hash);
    expect(document.standards.cedar?.languageVersion).toBe(boundary.policy.cedarLangVersion);
    expect(document.standards.cedar?.engineVersion).toMatch(/^\d+\.\d+\.\d+/);
    /* Generations are the sealed state of §3 (SUP-1380). Until a node keeps
       them there is no generation to serve, and `0` would claim the pack's own
       set is the first of a history this node does not have. */
    expect(document.standards.cedar).not.toHaveProperty('generation');
  });

  it('names the evidence the officer signed and the cloud that collects it', async () => {
    const [document, session] = await Promise.all([
      facts('clinic'),
      get<NodeSessionState>('clinic', '/internal/session'),
    ]);

    expect(document.standards.rats).toMatchObject({
      evidenceDigest: session.identity.evidenceDigest,
      cloudBuild: session.identity.cloudBuild,
    });
  });

  it('names the receipt key this node publishes and counts the receipts it has written', async () => {
    const [document, identity] = await Promise.all([
      facts('clinic'),
      get<IdentityDocument>('clinic', '/internal/identity'),
    ]);

    expect(document.standards.otel?.receiptKeyKid).toBe(identity.keys.receipt.kid);
    // Every node writes `policy.loaded` before it serves anything, so a count of
    // zero here would mean the projection is not reading this node's receipts.
    expect(document.standards.otel?.receipts).toBeGreaterThan(0);
    expect(document.standards.otel?.sdkVersion).toMatch(/^\d+\.\d+\.\d+/);
  });

  it('names the workload identity the Cedar principal is', async () => {
    const [document, identity] = await Promise.all([
      facts('clinic'),
      get<IdentityDocument>('clinic', '/internal/identity'),
    ]);

    expect(document.standards.spiffe?.spiffeId).toBe(identity.spiffeId);
    expect(document.standards.spiffe?.instance).toBe(identity.instance);
  });

  it('asks the records server what it is, rather than describing it', async () => {
    const document = await facts('clinic');

    expect(document.standards.mcp).toMatchObject({ server: 'cohort-agent-records' });
    // The tools the server advertises over the real transport, by their own
    // names: a count in words is the dashboard's to compose.
    expect(document.standards.mcp?.tools.sort()).toEqual([...TOOL_NAMES].sort());
    expect(document.standards.mcp?.sdkVersion).toMatch(/^\d+\.\d+\.\d+/);
  });

  it('points at the Agent Card a peer would fetch, and agrees with it', async () => {
    const document = await facts('clinic');
    const card = (await (await fetch(`${cohort.peer('clinic').gateOrigin}/.well-known/agent-card.json`)).json()) as {
      protocolVersion: string;
    };

    expect(document.standards.a2a?.agentCardUrl).toBe(`https://${hostnameOf('clinic')}/.well-known/agent-card.json`);
    expect(document.standards.a2a?.protocolVersion).toBe(card.protocolVersion);
    expect(document.standards.a2a?.schemas).toEqual(['CohortCriteria', 'LabRequest', 'PsiRound', 'CohortResult']);
  });

  describe('what this deployment does not have', () => {
    it('serves no records fact for a laboratory whose pack names no dataset', async () => {
      const document = await facts('lab-a');

      expect(document.standards.mcp).toBeNull();
    });

    it('serves no rails fact, because no deployment runs them yet', async () => {
      expect((await facts('clinic')).standards.guardrails).toBeNull();
    });

    it('keeps the passport profile and names no issuer where the pack names no provider', async () => {
      const oauth = (await facts('clinic')).standards.oauth;

      expect(oauth).toMatchObject({ profile: 'task-bound-jwt-holder-of-key' });
      expect(oauth).not.toHaveProperty('issuer');
      expect(oauth).not.toHaveProperty('clientId');
    });

    it('names no observer before any peer has handshaken this node', async () => {
      expect((await facts('lab-a')).standards.rats).not.toHaveProperty('lastObservedBy');
    });
  });

  describe('after a peer has attested this node and asked it something', () => {
    it('names that peer and when, because a node does not attest itself', async () => {
      const before = await facts('clinic');
      expect(before.standards.rats).not.toHaveProperty('lastObservedBy');

      // Pharma verifies the clinic's evidence over a pinned channel before it
      // sends anything, so a decision the clinic reached about Pharma is a
      // decision taken after Pharma read and accepted the clinic's evidence.
      const decision = await cohort.peer('pharma').handshake.initiate({
        peerOrganization: 'clinic',
        datasetId: 'clinic-records',
        proposal: { ...CLINIC_PROPOSAL },
      });
      expect(decision.outcome).toBe('ADMITTED');

      const after = await facts('clinic');
      expect(after.standards.rats?.lastObservedBy?.hostname).toBe(hostnameOf('pharma'));
      expect(Date.parse(after.standards.rats?.lastObservedBy?.at ?? '')).not.toBeNaN();
      // And the receipts of that handshake are counted in the same document.
      expect(after.standards.otel?.receipts).toBeGreaterThan(before.standards.otel?.receipts ?? 0);
    });
  });

  it('carries no sentence: every value on it is an identifier, a version or a count', async () => {
    const document = await facts('clinic');

    /* No value contains a space, which is stronger than "no sentence" and is
       exactly the rule: a tool name, a hostname, a hash, a SPIFFE id, a draft
       name and a semantic version are all one word, and the moment one of them
       is `4 tools` or `last observed by …` the node has started writing the
       screen's words (SUP-1313's rule; a wording change would also move the
       measured image digest, SUP-1292). */
    for (const [path, value] of textValuesOf(document)) {
      expect(value, path).not.toMatch(/\s/);
    }
  });
});

/** Every string in the document, by the path it sits at. */
function textValuesOf(value: unknown, path = ''): [string, string][] {
  if (typeof value === 'string') return [[path, value]];
  if (Array.isArray(value)) return value.flatMap((entry, index) => textValuesOf(entry, `${path}[${index}]`));
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value).flatMap(([key, entry]) => textValuesOf(entry, path === '' ? key : `${path}.${key}`));
  }
  return [];
}
