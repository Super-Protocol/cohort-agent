import { type EndpointVerdict, isEnvironmentReason, PeerVerifier } from '@cohort-agent/peer-attestation';
import { Logger, type Provider } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';

import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import { type IdentityProviderAttestor, type ProviderAttestation, TokenValidator } from './token-validator.js';

/**
 * The one validator of this process, or `null` on a node whose signed pack names
 * no identity provider.
 *
 * One instance rather than one per request because the key set is the thing worth
 * keeping: `jose` caches the issuer's JWKS inside the resolver and re-fetches it
 * when a token arrives with an unknown `kid`, so a validator built per request
 * would fetch the discovery document and the key set on every call to every
 * console route. The attestation of the provider's own deployment is kept beside
 * it for the same reason and on the same cadence (ADR-010 §6).
 */
export const CONSOLE_TOKEN_VALIDATOR = Symbol('CONSOLE_TOKEN_VALIDATOR');

export const consoleTokenValidatorProvider: Provider = {
  provide: CONSOLE_TOKEN_VALIDATOR,
  inject: [NODE_CONFIG, ModuleRef],
  useFactory: (config: NodeConfig, moduleRef: ModuleRef): TokenValidator | null => {
    const log = new Logger('ConsoleAuth');
    if (config.identityProvider === null) {
      log.log('no trust.identityProvider in the signed pack: the console surface is open');
      return null;
    }
    log.log(
      `the console surface requires a token from ${config.identityProvider.issuer} for ${config.identityProvider.clientId}`,
    );
    if (config.identityProvider.evidence === undefined) {
      log.warn(
        'the signed document pins no deployment evidence for this identity provider: ' +
          'its own deployment is not checked and no change receipt carries idp.evidence_digest',
      );
    }
    return new TokenValidator(config.identityProvider, {
      attestProvider: attestorOf(moduleRef, log),
    });
  },
};

/**
 * The provider's deployment, checked through this node's own `PeerVerifier`.
 *
 * `ModuleRef` rather than the verifier itself, and resolved at the first
 * attestation rather than here: `AuthModule` is constructed right after the pack
 * it reads the provider out of, before `TrustModule` builds the verifier over the
 * same pack's roots (`app.module.ts`). Asking for it lazily keeps that order
 * intact — the first console request cannot arrive before the application has
 * finished starting, so by the time this runs the verifier exists.
 *
 * The **evidence in force** is the validator's, which is the settings' provider
 * after an officer has applied one and the pack's generation 0 before that. So a
 * moved pin is attested against the moved pin, the same way `reconfigure` makes a
 * moved issuer verify against the moved issuer.
 */
function attestorOf(moduleRef: ModuleRef, log: Logger): IdentityProviderAttestor {
  return async (evidence) => {
    const verifier = moduleRef.get(PeerVerifier, { strict: false });
    const verdict = await verifier.verifyIdentityProvider(evidence);
    const attestation = attestationOf(verdict);
    if (!attestation.ok) log.warn(`identity provider ${evidence.hostname}: ${attestation.detail}`);
    return attestation;
  };
}

/**
 * The verdict, as the validator's two refusals.
 *
 * The split is the one `ENVIRONMENT_REASONS` already draws and that the handshake
 * draws with it: a host that could not be read, a bundle the platform has not
 * re-signed yet and a channel that would not open are the **environment**, which
 * is asked again and is `provider-unreachable`; everything else — a digest nobody
 * approved, a chain that does not terminate in a pinned root, a bundle dated in
 * the future — is an answer *about the deployment*, which is
 * `provider-unattested` and is not fixed by waiting.
 *
 * An `ERROR` outcome is a misconfiguration of this organization's own documents
 * (no root pinned for the provider's cloud, a digest that is not a digest). It is
 * `provider-unattested` too, because the node cannot tell anybody this provider
 * is the approved one — which is the only claim the refusal makes.
 *
 * **One departure from that split, and it is the provider's alone.** A host that
 * *answered* the evidence path with a 4xx is `evidence.fetch`, an environment
 * reason, because for a **peer** that is right: a cluster space that has just
 * been published serves a 404 for a moment and the handshake asks again
 * (SUP-1281). For the provider it is wrong in the one direction that matters —
 * a Keycloak replaced by a deployment that is not on the platform at all answers
 * 404 forever, and classing it as the environment tells every operator of the
 * organization to wait for an outage that is not one (CTO review of PR #128).
 * So a client error here is `provider-unattested`; 5xx stays the environment,
 * because a gateway that is failing is a gateway that may stop failing.
 *
 * Decided on the **status carried by the refusal** and never on its prose: a
 * caller that matched on `detail` would be one rewording away from sending an
 * outage to the wrong screen.
 *
 * Exported because it is the classification and not the wiring: which screen an
 * operator is sent to is decided here, and it is checked directly in
 * `__tests__/provider-attestation.spec.ts` rather than through a Nest module.
 */
export function attestationOf(verdict: EndpointVerdict): ProviderAttestation {
  if (verdict.outcome === 'VERIFIED') return { ok: true, evidenceDigest: verdict.endpoint.evidenceDigest };
  const detail = `${verdict.stage}/${verdict.reason}: ${verdict.detail}`;
  const answered = verdict.status !== undefined && verdict.status >= 400 && verdict.status < 500;
  return isEnvironmentReason(verdict.reason) && !answered
    ? { ok: false, refusal: 'provider-unreachable', detail }
    : { ok: false, refusal: 'provider-unattested', detail };
}
