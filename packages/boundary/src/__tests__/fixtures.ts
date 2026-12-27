import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  type ExchangeContext,
  type ExchangeRequest,
  type OrganizationPack,
  organizationPackSchema,
} from '@cohort-agent/schemas';

import { BoundaryEngine } from '../engine.js';
import { loadEntityStore } from '../entities.js';
import { loadPolicySet, verifyPolicySet } from '../policy-set.js';

/** Repository root, from `packages/boundary/src/__tests__`. */
export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

export const policiesDir = join(repoRoot, 'policies');

export const ORGANIZATIONS = ['pharma', 'clinic', 'lab-a', 'lab-b', 'lab-c'] as const;

export type Organization = (typeof ORGANIZATIONS)[number];

export function readPack(organization: Organization): OrganizationPack {
  return organizationPackSchema.parse(JSON.parse(readFileSync(join(policiesDir, organization, 'pack.json'), 'utf8')));
}

/** Load one organization's boundary exactly as a node does at start-up. */
export async function loadBoundary(organization: Organization): Promise<BoundaryEngine> {
  const pack = readPack(organization);
  const directory = join(policiesDir, organization);
  const unverified = await loadPolicySet({ organization, directory });
  const policySet = await verifyPolicySet(unverified, pack.officer);
  return new BoundaryEngine(policySet, await loadEntityStore(directory));
}

/**
 * The stable SPIFFE id of an organization's node, as the entity store declares
 * it: the evidence hostname is the trust domain, and the first 12 hex of the
 * approved digest identify the deployment (architecture 4.1).
 */
export function spiffeIdOf(organization: Organization): string {
  const pack = readPack(organization);
  const approved = pack.trust.approvedDigests as { hostname: string; digest: string }[];
  const hostname = `${organization}.conf-apps.superprotocol.dev`;
  const digest = approved.find((entry) => entry.hostname === hostname)?.digest ?? pack.trust.boundary.evidenceDigest;
  return `spiffe://${hostname}/cohort-agent/node/${digest.slice(0, 12)}`;
}

/**
 * The exchange request of architecture 4.3, with the Clinic as the subject and
 * the clinic's cohort dataset as the resource.
 */
export function exchangeRequest(overrides: Partial<ExchangeContext> = {}): ExchangeRequest {
  const clinic = readPack('clinic');
  return {
    subject: { type: 'agent', id: spiffeIdOf('clinic'), properties: { instance: 'i-01' } },
    action: { name: 'exchange' },
    resource: { type: 'dataset', id: 'clinic-records' },
    context: {
      outputKind: 'range',
      minSampleSize: 10,
      roundingWidth: 20,
      attributeClasses: ['dx.c50', 'biomarker.x.presence', 'age.band'],
      rawRecords: false,
      freeText: false,
      purpose: 'cohort-feasibility',
      passportDepth: clinic.trust.boundary.passportScope.depth,
      passportKMin: clinic.trust.boundary.passportScope.kMin,
      passportKMax: clinic.trust.boundary.passportScope.kMax,
      ...overrides,
    },
  };
}
