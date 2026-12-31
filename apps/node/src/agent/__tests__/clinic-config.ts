import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { TrustStore } from '@cohort-agent/peer-attestation';
import { organizationPackSchema } from '@cohort-agent/schemas';

import type { NodeConfig } from '../../config/node-config.js';
import { attributeClassesOf } from '../vocabulary.js';
import { repoRoot } from './local-records.js';

/**
 * The Clinic's committed configuration, as a unit test needs it.
 *
 * The boundary section, the officer and the attribute classes are the committed
 * ones — a test that invented them would be asserting against its own fixture
 * rather than against the policy set the recording runs on. `trust` is not used
 * by the agent itself, so it is the unloaded store: nothing in these tests opens
 * a channel.
 */
export function clinicConfig(overrides: Partial<NodeConfig> = {}): NodeConfig {
  const pack = organizationPackSchema.parse(
    JSON.parse(readFileSync(join(repoRoot, 'policies', 'clinic', 'pack.json'), 'utf8')),
  );
  const entities = JSON.parse(readFileSync(join(repoRoot, 'policies', 'clinic', 'entities.json'), 'utf8')) as unknown[];

  return {
    trust: null as unknown as TrustStore,
    boundary: pack.trust.boundary,
    peers: pack.trust.peers,
    organization: pack.organization,
    officer: pack.officer,
    packDocument: pack,
    hostname: 'clinic.conf-apps.superprotocol.dev',
    instance: 'i-01',
    policyDirectory: join(repoRoot, 'policies', 'clinic'),
    port: 0,
    sessionId: 's-clinic',
    receiptsDirectory: '/does/not/exist',
    stateDirectory: null,
    stateKey: null,
    model: null,
    modelApiKey: null,
    guardrails: null,
    identityProvider: pack.trust.identityProvider ?? null,
    oidcClientSecret: pack.credentials?.oidcClientSecret ?? null,
    recordsMcpUrl: null,
    datasetDirectory: null,
    study: null,
    studyBriefFile: null,
    driver: { autostart: false, readinessIntervalMs: 50, readinessTimeoutMs: 1_000, exchangeTimeoutMs: 1_000 },
    attributeClasses: attributeClassesOf(entities),
    ...overrides,
  };
}
