import { sha256OfText } from '@cohort-agent/peer-attestation';
import { CONSOLE_ROLES, type ConsoleRole, type PackIdentityProvider } from '@cohort-agent/schemas';
import {
  createRemoteJWKSet,
  customFetch,
  decodeProtectedHeader,
  type FetchImplementation,
  type JWTPayload,
  jwtVerify,
} from 'jose';

import type { ConsoleActor } from './console-actor.js';

/**
 * Why a refusal is an enum, again.
 *
 * The same reasoning as `A2A_REFUSALS`: the answer crosses a boundary — here the
 * one between the node and a browser — so it carries the reason the request was
 * refused and nothing a sentence could go in. Four of them are the sign-in
 * screen's own states (SUP-1389): an unreachable provider is the node's
 * connection, a rejected token is the deployment's issuer settings disagreeing
 * with the provider's, a token with none of the three roles needs an officer in
 * the identity provider, and a stale authentication needs the person to
 * re-authenticate. One "unauthorized" would have sent all four to the same
 * person, who would have been the wrong one three times.
 *
 * `no-role` and `stale-auth` are a 403: the token verified, and what is missing
 * is authority. Everything else is a 401.
 *
 * `provider-unattested` is the fifth of the sign-in screen's own states and the
 * one that is not about reachability (SUP-1422). The provider answered, and what
 * it published about its own deployment is not the version this organization
 * approved — a replaced Keycloak, which §6 says is refused the way a replaced
 * peer is. Kept apart from `provider-unreachable` because the two are answered by
 * different people: an outage is waited out, and a deployment nobody approved is
 * either approved or taken down.
 */
export const TOKEN_REFUSALS = [
  'no-token',
  'malformed',
  'signature',
  'issuer',
  'audience',
  'expired',
  'not-yet-valid',
  'issued-in-the-future',
  'provider-unreachable',
  'provider-unattested',
  'no-role',
] as const;
export type TokenRefusal = (typeof TOKEN_REFUSALS)[number];

export type TokenVerdict = { ok: true; actor: ConsoleActor } | { ok: false; refusal: TokenRefusal };

/**
 * The clock skew every time check allows, in seconds (ADR-010 §1.2).
 *
 * One value for `exp`, `nbf` and `iat`, because they are one question — is this
 * token current — asked at three edges, and two tolerances would be two answers.
 */
export const CLOCK_SKEW_SECONDS = 60;

/** How fresh an authentication an officer write needs (ADR-010 §1.2, §6). */
export const OFFICER_AUTH_MAX_AGE_MS = 10 * 60_000;

/** What `fetch` is allowed to take for discovery, before the provider counts as unreachable. */
const DISCOVERY_TIMEOUT_MS = 5_000;

/**
 * How long an attestation of the provider's own deployment stands (ADR-010 §6).
 *
 * The attestation is taken whenever the node reads the provider's key set — the
 * first read and every refresh, which is where a rebuilt realm shows up — and
 * this bounds the gap between two such reads on a deployment that is quietly
 * serving tokens from a cached key set. Ten minutes, the same number an officer's
 * authentication is fresh for, because it answers the same question: how old an
 * observation may a change be authorized on.
 */
export const PROVIDER_ATTESTATION_MAX_AGE_MS = 10 * 60_000;

/** The provider's own Deployment Evidence, as the signed document pins it. */
export type IdentityProviderEvidence = NonNullable<PackIdentityProvider['evidence']>;

/**
 * What the node observed on the provider's own deployment.
 *
 * `evidenceDigest` is the digest the running provider **attested to**, not the one
 * the document declares: they are equal by construction on the `ok` branch, and
 * recording the observed one is what makes `idp.evidence_digest` on a change
 * receipt a measurement rather than a copy of a setting (SUP-1422).
 */
export type ProviderAttestation =
  | { ok: true; evidenceDigest: string }
  | { ok: false; refusal: 'provider-unreachable' | 'provider-unattested'; detail: string };

/**
 * How this node checks the provider's own deployment.
 *
 * A function rather than the `PeerVerifier` itself, because the validator has no
 * business knowing what a pinned channel is: what it needs is an answer about the
 * host it is about to read keys from. `apps/node/src/auth/token-validator.provider.ts`
 * binds the verifier behind it; the suites bind a stub and drive the three
 * answers directly.
 */
export type IdentityProviderAttestor = (evidence: IdentityProviderEvidence) => Promise<ProviderAttestation>;

/**
 * The provider answered and is not the deployment this organization approved.
 *
 * Its own type for the reason `JwksUnavailable` has one: the refusal is reached
 * from inside `jose`'s key resolver as well as from the discovery path, and
 * without a marker a refusal about the deployment arrives at `refusalOf` looking
 * like a refusal about the token.
 */
export class ProviderUnattested extends Error {
  constructor(detail: string) {
    super(detail);
    this.name = 'ProviderUnattested';
  }
}

/**
 * The node's one enforcement point for the operator console (ADR-010 §1.2).
 *
 * It verifies an access token against the issuer the **signed pack** names, and
 * resolves the role from the claim that pack points at. Both halves come from
 * `trust.identityProvider`, which sits under the officer's signature, so pointing
 * a deployment at another issuer or at another role claim is a change somebody
 * signed rather than a change somebody deployed.
 *
 * What it does not do is as deliberate as what it does. It is not an OIDC client:
 * it never exchanges a code, never holds the client secret and never sees a
 * refresh token — that is the dashboard's, in its own container of the same Pod.
 * It does not read a role from a request body, does not trust the `kid` to name a
 * key it has not fetched from the issuer's own JWKS, and does not accept an
 * issuer by prefix: `iss` is compared by equality, because a provider whose
 * issuer follows the request's `Host` header cannot be pinned at all (§6).
 *
 * ## The JWKS
 *
 * Discovery is read once from `<issuer>/.well-known/openid-configuration` and
 * the document is required to name the configured issuer as its own — a provider
 * that disagrees with the pack about who it is has nothing more to say. The key
 * set is then `jose`'s `createRemoteJWKSet`, which caches it and re-fetches it
 * when a token arrives with a `kid` the cache does not hold. That is the correct
 * behaviour on a realm restore: a rebuilt realm is a `kid` the node has never
 * seen, refused until the refresh finds it (ADR-010 §6, Q17).
 *
 * ## The provider's own deployment
 *
 * Where the signed document pins `evidence`, every read of that key set is
 * preceded by a check of the provider's **own** Deployment Evidence, on a channel
 * pinned to the leaf it was served on, against the cloud root the officer pinned
 * and the digest they approved (SUP-1422, ADR-010 §6). A provider serving a
 * different digest, or none, is refused `provider-unattested` — a replaced
 * Keycloak refused the way a replaced peer is — and no key is read from it.
 *
 * It runs at the two moments a key arrives from the network and not on every
 * request: the first read, and every refresh `jose` makes for a `kid` it does not
 * hold, which is exactly the moment a rebuilt realm appears. Between them the
 * observation stands for `PROVIDER_ATTESTATION_MAX_AGE_MS`, and what it observed
 * is what a change receipt carries as `idp.evidence_digest`.
 *
 * Where the document pins no `evidence` nothing is checked and no digest is
 * recorded, which is the same absence `verify` prints as "identity provider: not
 * attested". It is not a default that hides: the console says so on the screen.
 */
export class TokenValidator {
  #provider: PackIdentityProvider;
  readonly #fetch: typeof fetch;
  readonly #cooldownMs: number;
  readonly #attest?: IdentityProviderAttestor;
  readonly #now: () => number;
  #keys?: KeySet;
  #discovery?: Promise<URL>;
  /**
   * The last observation of the provider's deployment: which pin it was taken
   * against, what it saw, and when.
   *
   * The pin is on it and is compared wherever the observation is read. An officer
   * may apply a different one while a pass is in flight (`reconfigure`), and an
   * observation of the provider that *was* pinned is not an observation of the
   * one that is — a receipt carrying it would name a deployment nobody is
   * checking any more.
   *
   * By value and not by object identity: every apply hands `reconfigure` a freshly
   * parsed document, so identity would call a display-name change a moved pin and
   * throw away an observation that is still true. The same comparison
   * `reconfigure` itself makes.
   */
  #attestation?: { pin: string; evidenceDigest: string; at: number };

  constructor(
    provider: PackIdentityProvider,
    options: {
      fetch?: typeof fetch;
      jwksCooldownMs?: number;
      jwksUri?: string;
      /** How the provider's own deployment is checked (ADR-010 §6). */
      attestProvider?: IdentityProviderAttestor;
      now?: () => number;
    } = {},
  ) {
    this.#provider = provider;
    this.#fetch = options.fetch ?? fetch;
    if (options.attestProvider !== undefined) this.#attest = options.attestProvider;
    this.#now = options.now ?? (() => Date.now());
    // `jose` waits this long before re-fetching a key set for an unknown `kid`.
    // Its own default is 30 seconds, which is right against a live realm and far
    // too long for a suite that rotates a key between two assertions.
    this.#cooldownMs = options.jwksCooldownMs ?? 30_000;
    if (options.jwksUri !== undefined) this.#discovery = Promise.resolve(new URL(options.jwksUri));
  }

  get provider(): PackIdentityProvider {
    return this.#provider;
  }

  /**
   * The digest the provider's deployment attested to when its keys were last read
   * (ADR-010 §2.3, §6).
   *
   * `undefined` where the signed document pins no evidence, or where nothing has
   * been read from the provider yet. It is the **observed** number and never the
   * declared one, which is what makes `idp.evidence_digest` on a published
   * receipt a thing the node saw rather than a thing it was configured with.
   */
  get observedEvidenceDigest(): string | undefined {
    const held = this.#attestation;
    return held !== undefined && held.pin === pinOf(this.#provider.evidence) ? held.evidenceDigest : undefined;
  }

  /**
   * Point this validator at the provider an officer applied (ADR-010 §1.3, §5.4).
   *
   * The identity provider starts in the signed pack and may afterwards be changed
   * through the console under the officer role, recorded like every other change.
   * This is the other half of that: a node that applied a new issuer and kept
   * verifying against the old one would be a node whose officer moved the door
   * and whose lock did not follow — and the change would look applied, because
   * the ledger and the settings document would both say so.
   *
   * The discovery document and the key set are **dropped**, not merged: they are
   * the previous issuer's, and a cached JWKS that still verified a token after
   * the issuer moved would be the one thing this class exists to prevent. The
   * next request re-discovers, which is one extra round trip on the first call
   * after a change.
   *
   * A reconfiguration to the same issuer and client is a no-op, so an officer who
   * applied a display-name change does not cost the node its key set.
   */
  reconfigure(provider: PackIdentityProvider): void {
    const unchanged =
      this.#provider.issuer === provider.issuer &&
      this.#provider.clientId === provider.clientId &&
      this.#provider.audienceClaim === provider.audienceClaim &&
      this.#provider.roleClaim === provider.roleClaim &&
      JSON.stringify(this.#provider.roles) === JSON.stringify(provider.roles) &&
      // The pin the running provider is held to. An officer who moved it and a
      // validator that kept attesting against the old one would be the same
      // defect as a moved issuer and a cached key set: applied on screen,
      // unchanged in the lock.
      JSON.stringify(this.#provider.evidence) === JSON.stringify(provider.evidence);
    this.#provider = provider;
    if (unchanged) return;
    this.#keys = undefined;
    this.#discovery = undefined;
    this.#attestation = undefined;
  }

  /**
   * Verify one access token.
   *
   * The order is the order of what each check can conclude: a token that is not a
   * JWT at all cannot have an issuer, a signature that does not verify makes
   * every claim in it worthless, and a role is read only after the claims it sits
   * beside have been established.
   */
  async verify(token: string | undefined): Promise<TokenVerdict> {
    if (token === undefined || token.trim() === '') return { ok: false, refusal: 'no-token' };

    let jwks: KeySet;
    try {
      jwks = await this.#jwks();
    } catch (cause) {
      return { ok: false, refusal: providerRefusalOf(cause) };
    }

    let payload: JWTPayload;
    let kid: string | undefined;
    try {
      kid = decodeProtectedHeader(token).kid;
      const verified = await jwtVerify(token, jwks, {
        issuer: this.#provider.issuer,
        clockTolerance: CLOCK_SKEW_SECONDS,
        // The audience is checked below rather than here: a provider that cannot
        // put an audience on an access token at all is accepted on `azp`, and
        // only where the signed pack says so (ADR-010 §1.2).
      });
      payload = verified.payload;
    } catch (cause) {
      return { ok: false, refusal: refusalOf(cause) };
    }

    if (!this.#audienceHolds(payload)) return { ok: false, refusal: 'audience' };
    // `jose` checks `exp` and `nbf` and has no opinion about an `iat` in the
    // future. A token issued after now — beyond the skew — is a clock the node
    // cannot reason about, and `auth_time` would be in the future with it.
    if (typeof payload.iat === 'number' && payload.iat > nowSeconds() + CLOCK_SKEW_SECONDS) {
      return { ok: false, refusal: 'issued-in-the-future' };
    }

    const role = this.roleOf(payload);
    if (role === undefined) return { ok: false, refusal: 'no-role' };
    if (payload.exp === undefined || payload.sub === undefined) return { ok: false, refusal: 'malformed' };

    /* **Pinned evidence implies an observed digest, or there is no actor.**
     *
     * `#attested` has already run and raised on everything it can conclude, so
     * reaching here with a pin and no observation means the observation was
     * dropped in between — a concurrent request whose own attestation was refused
     * clears the memo, and the verdict this call is about to return was computed
     * against a key set read before that. Rather than reason about the window,
     * the invariant is checked where the actor is assembled: a token is only ever
     * accepted with the digest that justifies the `idp.evidence_digest` its
     * change will be receipted with (CTO review of PR #128). The cost of the
     * false refusal this can produce is one retry; the cost of the alternative is
     * a published receipt that states a deployment nobody looked at.
     */
    const observed = this.observedEvidenceDigest;
    if (this.#provider.evidence !== undefined && observed === undefined) {
      return { ok: false, refusal: 'provider-unattested' };
    }

    return {
      ok: true,
      actor: {
        subject: payload.sub,
        subjectHash: await sha256OfText(`${this.#provider.issuer}|${payload.sub}`),
        role,
        ...(displayNameOf(payload) === undefined ? {} : { displayName: displayNameOf(payload) }),
        ...(typeof payload.auth_time === 'number' ? { authTime: new Date(payload.auth_time * 1_000) } : {}),
        expiresAt: new Date(payload.exp * 1_000),
        issuer: this.#provider.issuer,
        tokenHash: await sha256OfText(token),
        ...(typeof payload.jti === 'string' ? { jti: payload.jti } : {}),
        ...(kid === undefined ? {} : { kid }),
        ...(typeof payload.acr === 'string' ? { acr: payload.acr } : {}),
        ...(stringsAt(payload, '/amr') === undefined ? {} : { amr: stringsAt(payload, '/amr') }),
        /* What the provider's own deployment attested to when this node last read
           the key set that verified this token — the number a receipt of the
           change this token authorizes carries (ADR-010 §2.3). Absent only where
           the signed document pins no evidence for the provider, which the check
           above has just made the only way to reach this line with nothing here:
           that absence is what `verify` prints rather than a zero it hides. */
        ...(observed === undefined ? {} : { idpEvidenceDigest: observed }),
      },
    };
  }

  /**
   * The role this token carries, or `undefined`.
   *
   * Three rules, all of them ADR-010 §1.2, and the first two exist because a real
   * realm's token is noisy: Keycloak always carries `default-roles-<realm>`,
   * `offline_access` and `uma_authorization`, so **a name outside the three the
   * pack configures is ignored** rather than refused. If several of the three are
   * present **the highest wins**, because the roles are a ladder and a person who
   * holds both `officer` and `viewer` holds the officer's authority. If none is
   * present the request has no role at all, which the caller answers 403 to.
   */
  roleOf(payload: JWTPayload): ConsoleRole | undefined {
    const names = stringsAt(payload, this.#provider.roleClaim);
    if (names === undefined) return undefined;
    const held = new Set(names);
    // `CONSOLE_ROLES` is the ladder, lowest first; the last match is the highest.
    return [...CONSOLE_ROLES].filter((role) => held.has(this.#provider.roles[role])).at(-1);
  }

  #audienceHolds(payload: JWTPayload): boolean {
    const expected = this.#provider.clientId;
    if (this.#provider.audienceClaim === 'azp') return payload.azp === expected;
    const audience = payload.aud;
    if (typeof audience === 'string') return audience === expected;
    return Array.isArray(audience) && audience.includes(expected);
  }

  /**
   * The issuer's key set, wrapped so that "the provider did not answer" stays
   * distinguishable from "this token does not verify".
   *
   * `jose` resolves the key inside `jwtVerify`, so without the wrapper every
   * failure of the fetch arrives at `refusalOf` looking like a bad token. The two
   * refusals the resolver is allowed to make about the **token** pass through
   * untouched — a `kid` the issuer does not publish, and a key set with two keys
   * matching one header — and everything else is the issuer being unreadable.
   */
  async #jwks(): Promise<KeySet> {
    // The deployment before the document: a provider that is not the one this
    // organization approved has nothing the node wants to read, discovery
    // included.
    await this.#attested(false);
    if (this.#discovery === undefined) this.#discovery = this.#discover();
    const uri = await this.#discovery;
    if (this.#keys === undefined) {
      /* The injected `fetch`, so a suite that drives the key set drives the path
         the node actually takes to it — and, in front of it, this moment's
         attestation. `jose` calls this fetcher exactly when a key comes off the
         network: the first read, the refresh for a `kid` the cache does not hold,
         and the re-read once the cache has aged. Those are the moments a rebuilt
         or replaced realm appears, so each of them is taken as a **fresh**
         observation rather than the memo, whose age the request path is allowed
         to stand on. */
      const fetcher: FetchImplementation = async (url, options) => {
        await this.#attested(true);
        return await this.#fetch(url, options);
      };
      const keys = createRemoteJWKSet(uri, { cooldownDuration: this.#cooldownMs, [customFetch]: fetcher });
      this.#keys = Object.assign(async (...args: Parameters<KeySet>) => {
        try {
          return await keys(...args);
        } catch (cause) {
          const unattested = providerUnattestedIn(cause);
          if (unattested !== null) throw unattested;
          if (TOKEN_SIDE_JWKS_CODES.has((cause as { code?: string }).code ?? '')) throw cause;
          throw new JwksUnavailable(cause);
        }
      }, keys);
    }
    return this.#keys;
  }

  /**
   * That the provider's own deployment is the one this organization approved
   * (ADR-010 §6).
   *
   * Answers with the digest it observed, or throws: `ProviderUnattested` for a
   * deployment that is not the approved one, `JwksUnavailable` for a host that
   * could not be read at all. Both are distinguished from a bad token all the way
   * out, which is the whole reason they are typed.
   *
   * `force` is what separates the two callers. The request path asks with
   * `false` and is answered from the last observation while it is inside
   * `PROVIDER_ATTESTATION_MAX_AGE_MS`, because a console request is not a reason
   * to open a TLS connection to the provider. The key-set fetcher asks with
   * `true`: a key arriving from the network is the one moment a replaced
   * deployment can be caught, and a memo taken nine minutes ago would be the
   * thing that misses it.
   *
   * A node whose signed document pins no evidence has nothing to check and says
   * so by answering `undefined`, which is what leaves `idp.evidence_digest` off
   * the receipt. A node whose document pins one and that has **no attestor** is
   * the opposite case and is refused: it is a process built without the check,
   * and letting it through is how a receipt comes to carry a digest nobody
   * observed — which is the defect this issue is about (CTO review of PR #128).
   */
  async #attested(force: boolean): Promise<string | undefined> {
    const attest = this.#attest;
    const evidence = this.#provider.evidence;
    if (evidence === undefined) {
      this.#attestation = undefined;
      return undefined;
    }
    if (attest === undefined) {
      this.#attestation = undefined;
      throw new ProviderUnattested(
        'this deployment pins evidence for its identity provider and was built with no way to check it',
      );
    }

    const held = this.#attestation;
    if (
      !force &&
      held !== undefined &&
      held.pin === pinOf(evidence) &&
      this.#now() - held.at <= PROVIDER_ATTESTATION_MAX_AGE_MS
    ) {
      return held.evidenceDigest;
    }

    const verdict = await attest(evidence);
    if (!verdict.ok) {
      // Dropped rather than kept: an observation that has been contradicted is
      // not an observation the request path may stand on for another nine
      // minutes.
      this.#attestation = undefined;
      if (verdict.refusal === 'provider-unattested') throw new ProviderUnattested(verdict.detail);
      throw new JwksUnavailable(new Error(verdict.detail));
    }
    this.#attestation = { pin: pinOf(evidence), evidenceDigest: verdict.evidenceDigest, at: this.#now() };
    return verdict.evidenceDigest;
  }

  /**
   * `jwks_uri`, from the issuer's own discovery document.
   *
   * The document has to name the configured issuer as its `issuer`, or the node
   * is reading a provider that disagrees with the signed pack about who it is.
   * A failure here is cached as a failure for exactly one request: `#discovery`
   * is cleared, so an identity provider that was starting up is reached on the
   * next attempt rather than being unreachable for the life of the process.
   */
  async #discover(): Promise<URL> {
    const url = new URL(`${this.#provider.issuer.replace(/\/$/, '')}/.well-known/openid-configuration`);
    try {
      const response = await this.#fetch(url, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`${url} answered ${response.status}`);
      const document = (await response.json()) as { issuer?: unknown; jwks_uri?: unknown };
      if (document.issuer !== this.#provider.issuer) {
        throw new Error(`${url} names a different issuer than the signed pack does`);
      }
      if (typeof document.jwks_uri !== 'string') throw new Error(`${url} carries no jwks_uri`);
      return new URL(document.jwks_uri);
    } catch (cause) {
      this.#discovery = undefined;
      throw cause;
    }
  }
}

/**
 * The issuer did not answer when its key set was needed.
 *
 * Its own type because the key set is fetched **inside** `jwtVerify`, where a
 * failure is indistinguishable from a bad token unless it is marked: `jose` 6
 * lets a network failure in the resolver propagate as the raw `TypeError: fetch
 * failed` with no `code`, and a non-200 as a `JOSEError` with
 * `ERR_JOSE_GENERIC`. Both landed in `refusalOf`'s default branch and were
 * reported as `malformed` — a 401 telling a person their deployment's issuer
 * settings disagree with the provider, for an outage (CTO review of PR #97).
 *
 * The case is not the discovery path, which was already covered: it is the
 * re-fetch `jose` makes when a token arrives with an unknown `kid`, or when the
 * cached key set has aged past `cacheMaxAge`. On a realm that was restarted or
 * restored, that is exactly when it happens.
 */
/**
 * The resolver `jose` calls to turn a JWS header into a key.
 *
 * Named because this file wraps one: `jose` 6.1 types it inline on
 * `createRemoteJWKSet`'s return and exports no name for it.
 */
type KeySet = ReturnType<typeof createRemoteJWKSet>;

/**
 * The two things the key set may conclude about a **token** rather than about the
 * issuer: a `kid` it does not publish, and a key set in which two keys match one
 * header. Everything else out of the resolver is the issuer being unreadable.
 */
const TOKEN_SIDE_JWKS_CODES = new Set(['ERR_JWKS_NO_MATCHING_KEY', 'ERR_JWKS_MULTIPLE_MATCHING_KEYS']);

class JwksUnavailable extends Error {
  constructor(cause: unknown) {
    super(`the issuer's key set could not be read: ${(cause as Error)?.message ?? String(cause)}`);
    this.name = 'JwksUnavailable';
  }
}

/** ADR-010 §1.2: an officer's write needs an authentication inside ten minutes. */
export function authenticationIsFresh(actor: ConsoleActor, now: Date = new Date()): boolean {
  if (actor.authTime === undefined) return false;
  const age = now.getTime() - actor.authTime.getTime();
  return age >= -CLOCK_SKEW_SECONDS * 1_000 && age <= OFFICER_AUTH_MAX_AGE_MS;
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1_000);
}

/**
 * Which of `jose`'s refusals this was.
 *
 * By error code rather than by message: the codes are the library's published
 * contract and a message is not, and the sign-in screen draws a different screen
 * for a provider whose keys do not verify this token than for one whose clock
 * has run out.
 */
function refusalOf(cause: unknown): TokenRefusal {
  if (providerUnattestedIn(cause) !== null) return 'provider-unattested';
  if (cause instanceof JwksUnavailable) return 'provider-unreachable';
  const code = (cause as { code?: string }).code;
  switch (code) {
    case 'ERR_JWT_EXPIRED':
      return 'expired';
    case 'ERR_JWT_CLAIM_VALIDATION_FAILED':
      return (cause as { claim?: string }).claim === 'nbf' ? 'not-yet-valid' : 'issuer';
    case 'ERR_JWS_SIGNATURE_VERIFICATION_FAILED':
    case 'ERR_JWKS_NO_MATCHING_KEY':
      return 'signature';
    case 'ERR_JWKS_TIMEOUT':
    case 'ERR_JWKS_MULTIPLE_MATCHING_KEYS':
      return 'provider-unreachable';
    default:
      return 'malformed';
  }
}

/** The pinned evidence as one comparable value, for "is this still the pin in force". */
function pinOf(evidence: IdentityProviderEvidence | undefined): string {
  return JSON.stringify(evidence);
}

/**
 * Which of the two provider refusals a failed `#jwks()` was.
 *
 * The default is `provider-unreachable` and not `malformed`, because everything
 * that path throws is about the provider: `#attested` raises the two typed
 * errors, `#discover` raises its own failures, and `jose`'s resolver failures
 * arrive already wrapped.
 */
function providerRefusalOf(cause: unknown): TokenRefusal {
  return providerUnattestedIn(cause) !== null ? 'provider-unattested' : 'provider-unreachable';
}

/**
 * The `ProviderUnattested` inside an error, however deep `jose` wrapped it.
 *
 * The attestation runs inside the fetcher `createRemoteJWKSet` calls, and what a
 * library does with an error its callback threw is not part of its published
 * contract — `jose` 6 propagates it, and a future version wrapping it in a
 * `JOSEError` with `cause` would turn the refusal into `malformed`: a 401 telling
 * a person their token is wrong, for a Keycloak nobody approved. The chain is
 * walked instead of trusted, with a bound because `cause` may be cyclic.
 */
function providerUnattestedIn(cause: unknown): ProviderUnattested | null {
  let current: unknown = cause;
  for (let depth = 0; depth < 8 && current !== null && current !== undefined; depth += 1) {
    if (current instanceof ProviderUnattested) return current;
    current = (current as { cause?: unknown }).cause;
  }
  return null;
}

/** `name`, else `preferred_username`. Never `email`: a published receipt carries neither. */
function displayNameOf(payload: JWTPayload): string | undefined {
  for (const claim of ['name', 'preferred_username'] as const) {
    const value = payload[claim];
    if (typeof value === 'string' && value.trim() !== '') return value.slice(0, 200);
  }
  return undefined;
}

/**
 * The array of strings at an RFC 6901 pointer, or `undefined`.
 *
 * `undefined` for anything that is not an array of strings — a claim the provider
 * spells differently, a single string, an object — because "this token names no
 * role" and "this token's roles are shaped oddly" are the same fact as far as the
 * node is concerned: there is no role to act on, which is a 403 and not a crash.
 */
function stringsAt(payload: JWTPayload, pointer: string): readonly string[] | undefined {
  let value: unknown = payload;
  for (const raw of pointer.split('/').slice(1)) {
    const key = raw.replaceAll('~1', '/').replaceAll('~0', '~');
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  if (!Array.isArray(value)) return undefined;
  const names = value.filter((name): name is string => typeof name === 'string');
  return names.length === value.length ? names : undefined;
}
