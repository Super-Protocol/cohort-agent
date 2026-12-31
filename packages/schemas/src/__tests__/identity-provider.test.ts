import { describe, expect, it } from 'vitest';

import { identityProviderSchema, whoamiSchema } from '../console.js';
import { organizationPackSchema } from '../policy-set.js';

/**
 * The identity provider as signed state (ADR-010 §1.3), and the one document the
 * node serves about a token it verified.
 *
 * Two claims are under test and both are about where a value may come from. The
 * provider is **inside** the officer-signed `trust` section, so a deployment
 * cannot be pointed at another issuer without a signature; the client secret is
 * **outside** it, so it is not published with the session bundle. Everything else
 * here is the defaulting, which exists so that a pack may name an issuer and a
 * client and nothing else and still be unambiguous about which claim the roles
 * are read from.
 */
const PROVIDER = {
  issuer: 'https://cohort-rec-clinic-idp.conf-apps.superprotocol.dev/realms/clinic',
  clientId: 'cohort-agent',
  displayName: 'Clinic identity',
};

/** 32 random bytes as `tools/make-pack.mjs` writes them (ADR-010 §3.2). */
const STATE_KEY = Buffer.alloc(32, 7).toString('base64');

const packWith = (extra: { identityProvider?: unknown; credentials?: unknown }) => ({
  version: '1',
  organization: 'clinic',
  officer: { kid: 'k', jwk: {} },
  trust: {
    organization: 'clinic',
    roots: [],
    approvedDigests: [],
    peers: [],
    ...(extra.identityProvider === undefined ? {} : { identityProvider: extra.identityProvider }),
    boundary: {
      role: 'clinic',
      displayName: 'Clinic',
      evidenceDigest: 'a'.repeat(64),
      cloud: 'recording-cloud-2',
      cloudBuild: 'api-6d36444',
      datasetId: 'clinic-records',
      passportScope: { depth: 1, kMin: 10, kMax: 20 },
    },
  },
  trustSignature: 'aaa.bbb.ccc',
  ...(extra.credentials === undefined ? {} : { credentials: extra.credentials }),
});

describe('the identity provider in the signed pack', () => {
  it('defaults the role claim, the role names and the audience claim', () => {
    const parsed = identityProviderSchema.parse(PROVIDER);

    expect(parsed.roleClaim).toBe('/realm_access/roles');
    expect(parsed.roles).toEqual({ officer: 'officer', operator: 'operator', viewer: 'viewer' });
    expect(parsed.audienceClaim).toBe('aud');
  });

  it('takes the flat roles claim the recording realms map', () => {
    // SUP-1378's realms deliver the three names as a flat `roles` array beside
    // Keycloak's own `realm_access`, which is why the claim is a pointer.
    expect(identityProviderSchema.parse({ ...PROVIDER, roleClaim: '/roles' }).roleClaim).toBe('/roles');
  });

  it('refuses a role claim that is not a JSON pointer, and an issuer that is not a URL', () => {
    expect(identityProviderSchema.safeParse({ ...PROVIDER, roleClaim: 'realm_access.roles' }).success).toBe(false);
    expect(identityProviderSchema.safeParse({ ...PROVIDER, issuer: 'clinic-idp' }).success).toBe(false);
  });

  it('refuses a client secret inside it, wherever a well-meaning editor puts one', () => {
    expect(identityProviderSchema.safeParse({ ...PROVIDER, clientSecret: 'shhh' }).success).toBe(false);
  });

  it('is accepted in the pack with the secret beside the signed section', () => {
    const parsed = organizationPackSchema.safeParse(
      packWith({ identityProvider: PROVIDER, credentials: { oidcClientSecret: 'shhh', stateKey: STATE_KEY } }),
    );
    expect(parsed.success).toBe(true);
  });

  it('is accepted with no secret at all, for a public client', () => {
    expect(
      organizationPackSchema.safeParse(packWith({ identityProvider: PROVIDER, credentials: { stateKey: STATE_KEY } }))
        .success,
    ).toBe(true);
  });

  it('requires the state key beside it, because an applied change is written outside the TEE', () => {
    const parsed = organizationPackSchema.safeParse(packWith({ identityProvider: PROVIDER }));

    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map((issue) => issue.path.join('.'))).toContain('credentials.stateKey');
  });

  it('refuses a state key in a pack that names no provider', () => {
    const parsed = organizationPackSchema.safeParse(packWith({ credentials: { stateKey: STATE_KEY } }));

    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map((issue) => issue.path.join('.'))).toContain('credentials.stateKey');
    expect(JSON.stringify(parsed.error?.issues)).not.toContain(STATE_KEY);
  });

  it('refuses a state key that is not 32 bytes', () => {
    for (const wrong of ['', 'c2hvcnQ=', Buffer.alloc(16, 7).toString('base64'), `${STATE_KEY}extra`]) {
      const parsed = organizationPackSchema.safeParse(
        packWith({ identityProvider: PROVIDER, credentials: { stateKey: wrong } }),
      );
      expect(parsed.success).toBe(false);
    }
  });

  it('refuses a client secret in a pack that names no provider', () => {
    const parsed = organizationPackSchema.safeParse(packWith({ credentials: { oidcClientSecret: 'shhh' } }));

    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map((issue) => issue.path.join('.'))).toContain('credentials.oidcClientSecret');
    // The refusal names the field and never the value: a schema error ends up in
    // a log line (`NodeConfigError` in `apps/node`).
    expect(JSON.stringify(parsed.error?.issues)).not.toContain('shhh');
  });

  it('leaves a pack that names no provider exactly as it was', () => {
    const parsed = organizationPackSchema.safeParse(packWith({}));

    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.trust.identityProvider).toBeUndefined();
  });
});

describe('whoami', () => {
  const whoami = {
    subjectHash: `sha256/${'a'.repeat(43)}`,
    role: 'officer',
    displayName: 'A. Officer',
    authTime: '2026-12-31T10:00:00.000Z',
    expiresAt: '2026-12-31T10:05:00.000Z',
    provider: 'Clinic identity',
    issuer: PROVIDER.issuer,
  };

  it('carries the subject hash a receipt would carry, and the name beside it', () => {
    expect(whoamiSchema.safeParse(whoami).success).toBe(true);
  });

  it('carries neither the token nor anything that could stand in for one', () => {
    for (const smuggled of [{ accessToken: 'ey' }, { sub: 'f:1:officer' }, { email: 'officer@clinic.example' }]) {
      expect(whoamiSchema.safeParse({ ...whoami, ...smuggled }).success).toBe(false);
    }
  });

  it('refuses a role outside the three', () => {
    expect(whoamiSchema.safeParse({ ...whoami, role: 'admin' }).success).toBe(false);
  });
});
