import { z } from 'zod';

import { evidenceDigestSchema, hostnameSchema, sha256Schema, tokenSchema } from './common.js';
import { identityProviderSchema } from './console.js';

/**
 * `policy-set.json` — the file manifest the privacy officer signs, because a
 * human should sign what they read (architecture 4.5, ADR-003 item 6).
 *
 * `meaningHash` is the other hash: SHA-256 over JCS of Cedar's own policy AST,
 * the schema JSON and the Cedar language version. It is the value that travels
 * in handshakes, passports and receipts, and recording it here is what puts it
 * under the officer's signature too.
 */
export const policySetManifestSchema = z
  .object({
    version: z.string(),
    organization: tokenSchema,
    author: z.string(),
    approvedBy: z.string(),
    approvedAt: z.iso.datetime(),
    cedarLangVersion: z.string(),
    /**
     * Version of the closed AuthZEN-to-Cedar mapping table the policies were
     * approved against (ADR-003 item 3). The table decides what an action name
     * and an entity type *mean*, so a change to it must be visible to the
     * officer who signs this manifest.
     */
    mappingVersion: z.int().min(1),
    files: z.array(z.object({ path: z.string(), sha256: sha256Schema }).strict()).min(1),
    meaningHash: sha256Schema,
  })
  .strict();

/**
 * The boundary half of the organization pack (architecture 1).
 *
 * The pack is one Kubernetes Secret with one officer signature over one `trust`
 * section; `TrustStore` (SUP-1242) reads the roots, the peers and the approved
 * digests out of it, and this is the rest — what the **node** needs and the gate
 * does not. It lives *inside* `trust` on purpose: `trustSignature` covers that
 * object, so the officer signs the boundary configuration with everything else,
 * and there is no second signature to keep in step.
 *
 * The node's own evidence digest is here rather than in the environment because
 * an environment value in the Deployment spec is part of what that digest covers
 * (SUP-1242 review). The hostname is in the environment, where the chart renders
 * it and `evidence.exclude` keeps it out of the digest (ADR-007 item 5).
 */
export const packBoundarySchema = z
  .object({
    /** The organization's role, as a Cedar `Agent` attribute. */
    role: tokenSchema,
    /**
     * The organization's name as a reader sees it — `Pharma`, `Clinic`, `Lab A`.
     *
     * In the signed pack because the dashboard puts it on screen next to the
     * digest (SUP-1249): a display name derived from the organization id would be
     * the one label on that card that nobody approved, and a node that titled its
     * own card from an environment variable would be titling it from outside the
     * evidence digest.
     */
    displayName: z.string().min(1).max(40),
    /** This node's own Deployment Evidence digest, lower-case hex. */
    evidenceDigest: evidenceDigestSchema,
    /** The cloud this node runs in and the API build that collects its evidence. */
    cloud: tokenSchema,
    cloudBuild: tokenSchema,
    /** The dataset this organization exchanges over, or null where it has none. */
    datasetId: tokenSchema.nullable(),
    /**
     * What the privacy officer signed about passports (SUP-1247, ADR-005).
     *
     * Two roles in one object, in the two directions this node acts:
     *
     * - `kMin` and `kMax` bound the **root** passport this node may issue for a request of its
     *   own. A node cannot grant itself more than its officer approved, and once it is acting
     *   under a passport somebody else issued, the pack has no say — the scope travelled with
     *   the task and can only narrow from there.
     * - `depth` is the deepest chain this organization **accepts from a caller**: 0 for a
     *   sponsor that only ever originates, 1 for a clinic admitting a sponsor's request, 2 for a
     *   laboratory the clinic delegates to. `MAX_PASSPORT_DEPTH` bounds it globally; a pack may
     *   require less.
     */
    passportScope: z.object({ depth: z.int().min(0), kMin: z.int().min(0), kMax: z.int().min(0) }).strict(),
  })
  .strict();

/**
 * The Confidential Router, as the organization pack declares it (architecture 1
 * and 5.3).
 *
 * It lives inside `trust` beside `modelEndpoint`, which carries the hostname,
 * cloud and cloud build the endpoint is verified against: those three are what a
 * verification needs, and these are what a request needs. Both halves are under
 * the officer's `trustSignature`, because the reproducibility claim is about the
 * base path, the model name and the sampling settings, and a claim worth making
 * is a claim worth signing (ADR-007 item 6).
 *
 * The API key is **not** here and no longer under that signature: the signed
 * trust section is copied verbatim into the session bundle
 * (`trust/<organization>.approved-digests.json`) and that bundle is published, so
 * a credential inside it is a credential nothing downstream can strip — `verify`
 * re-checks the officer's signature over the section as it stands. It moved to
 * the pack's unsigned `credentials` sibling, where it still travels in the pack
 * Secret and nowhere else (SUP-1296).
 *
 * The Router is a **model dependency, not a peer**: `requireHardwareBoundSigner`
 * is waived for this endpoint alone and the observed binding is recorded in every
 * `agent.model.call` receipt (ADR-004 item 6).
 */
/**
 * The rails the agent's model calls run under (ADR-010 §8.2).
 *
 * Two values, and they are a pair: `version` is the NeMo Guardrails release
 * pinned in the `guardrails` image, `configHash` is the SHA-256 over the rails
 * configuration directory this pack carries under `guardrails`. Both are inside
 * `trust.model` and therefore under the officer's signature, because "input and
 * output rails ran under configuration `<hash12>`" is a claim about a
 * conclusion, and a claim worth making is a claim worth signing (ADR-007 item 6).
 *
 * The node recomputes the hash of the mounted directory at start-up and refuses
 * to start when it differs, exactly as it refuses a policy set whose files do
 * not match the manifest. Because the hash covers *every* file in that
 * directory, there is no way to mount a rails file the officer did not sign —
 * including a `config.py`, which NeMo Guardrails would load as custom actions.
 *
 * **Optional, and deliberately so.** A pack that declares a model and no rails
 * is a deployment that runs no rails, and the node says exactly that: the
 * guardrails facts are `null`, the standards table's row and the model-call chip
 * do not appear, and `verify` states that the bundle names no rails rather than
 * passing in silence (the honesty rule of SUP-1388). The alternative — requiring
 * it beside every model — would make a pack whose rails were dropped fail to
 * start, which reads better until the first time somebody needs a node up
 * without them and edits the one check that says so.
 */
export const packGuardrailsSchema = z
  .object({
    /** The library version pinned in the sidecar image, e.g. `0.25.0`. */
    version: z.string().min(1).max(32),
    /** SHA-256 over the canonical form of the rails configuration directory. */
    configHash: sha256Schema,
  })
  .strict();

export const packModelSchema = z
  .object({
    /** The OpenAI-compatible base path on the endpoint host, e.g. `/v1`. */
    basePath: z.string().regex(/^\/[a-z0-9/_-]*$/, 'must be an absolute path'),
    /** The rails every completion for this deployment runs under, where it has any. */
    guardrails: packGuardrailsSchema.optional(),
    /** The model to ask for, as the Router names it, e.g. `qwen/qwen3-coder-next`. */
    name: z.string().min(1),
    /** Sampling settings the recording is reproducible under (docs/local-agent.md). */
    sampling: z
      .object({
        temperature: z.number().min(0).max(2),
        topP: z.number().min(0).max(1),
        seed: z.int(),
        maxOutputTokens: z.int().min(1),
      })
      .strict(),
  })
  .strict();

/**
 * The credentials half of the pack: everything that is a secret rather than a claim.
 *
 * An **unsigned sibling** of `trust`, which is the whole point of it. The officer signs what the
 * deployment asserts about itself and about its peers, and that signed section is published — the
 * node archives it verbatim into its session bundle and a recording commits it beside the video.
 * A credential under that signature is a credential that travels wherever the evidence travels and
 * that nothing downstream may remove, because removing it would break the very signature `verify`
 * re-checks (`packages/peer-attestation/src/trust-pack.ts`, SUP-1296).
 *
 * Leaving it unsigned costs nothing it was buying: a forged key does not open the Router, and a
 * key swapped by whoever can already write this Secret is a compromise of the Secret itself. What
 * the officer approves about the model — the endpoint, the model name and the sampling settings —
 * stays signed in `trust.model`.
 *
 * `strict`, so a second credential has to be declared here rather than smuggled in beside this
 * one: `keyMaterialIn` refuses the whole object by name, and a reader of this schema should be
 * able to tell what the pack can carry.
 */
export const packCredentialsSchema = z
  .object({
    /** The Router API key. One per deployment, minted by a human (SUP-1241). */
    modelApiKey: z.string().min(1).optional(),
    /**
     * The OIDC client secret the **dashboard** exchanges an authorization code with
     * (ADR-010 §1.3).
     *
     * Here and not in `trust.identityProvider` for the reason the Router key is
     * here: the signed section is archived verbatim into the published session
     * bundle, so a credential inside it is a credential nothing downstream may
     * strip. The chart mounts this Secret into the dashboard container read-only,
     * as it already does into the other three containers; the node never reads it,
     * because the node is not the OIDC client.
     *
     * Optional, because a provider whose client is public — PKCE and no secret —
     * is a shape this document should not refuse. A dashboard whose provider
     * expects a secret and finds none cannot complete the code exchange and says
     * so on the sign-in page rather than pretending to sign anybody in.
     */
    oidcClientSecret: z.string().min(1).optional(),
    /**
     * The key the node's applied state is sealed under (ADR-010 §3.2).
     *
     * 32 random bytes, base64 (44 characters), generated by the officer's own
     * tooling (`tools/make-pack.mjs`). The platform delivers a Secret only into
     * the TEE; a `PersistentVolumeClaim` is outside it and a host operator can
     * read and rewrite what is on it. So everything the node writes to the claim
     * is an AES-256-GCM envelope keyed by `HKDF(stateKey, "cohort-agent/state/v1")`,
     * with the file's own path as additional authenticated data — an envelope
     * cannot be moved into another slot. What it does **not** stop is a host
     * operator truncating the chain to an earlier applied generation, which every
     * signature then still checks out for; that one is detected from outside the
     * volume and is written down as such (ADR-010 §6).
     *
     * A node that finds a claim it cannot open with this key **refuses to start**,
     * the same no-degraded-mode rule as a bad pack signature. A credential and so
     * an unsigned sibling of `trust`, for the reason the Router key is: the signed
     * section travels verbatim into the published session bundle.
     *
     * Required exactly where `trust.identityProvider` is present, because that is
     * the pack whose console applies changes and therefore writes state; refused
     * where it is absent, because there would be nothing to seal.
     */
    stateKey: z
      .string()
      .regex(/^[A-Za-z0-9+/]{43}=$/, 'must be 32 random bytes, base64')
      .optional(),
  })
  .strict();

/**
 * As much of the pack as the node reads. `TrustStore.load` has already verified
 * the officer's signature over `trust` by the time this parses, so everything
 * under `trust` is signed; nothing in that section may be read before that.
 *
 * `credentials` is the exception and is read without a signature, because that is what it is: the
 * key is a bearer secret in a Secret this deployment alone can read, and a signature over it would
 * put it in the published bundle (see `packCredentialsSchema`). It is required exactly when
 * `trust.model` is present — a model dependency with no key cannot make a single call, and a key
 * with no model dependency is a credential this deployment has no use for.
 */
export const organizationPackSchema = z
  .object({
    version: z.literal('1'),
    organization: tokenSchema,
    officer: z.object({ kid: z.string().min(1), jwk: z.record(z.string(), z.unknown()) }).strict(),
    trust: z
      .object({
        organization: tokenSchema,
        /** Absent in a deployment with no model dependency; the labs have none. */
        model: packModelSchema.optional(),
        /**
         * The typed question this organization asks, where it asks one (SUP-1248).
         *
         * In the pack and not in a file or a parameter for the reason everything
         * organization-specific is: a value rendered into the manifest would make
         * every role attest to a different digest, and "approved digest" would
         * mean "approved role deployment" (ADR-007 item 6). It is a document, not
         * a credential — its shape is checked by `studyBriefSchema` in
         * `apps/node`, which is also what reads it.
         */
        study: z.looseObject({}).optional(),
        /**
         * The identity provider this organization authorizes console changes
         * through (ADR-010 §1.3), or absent.
         *
         * Absent is the behaviour of every deployment before stage 2: the node
         * enforces nothing on its loopback console, the dashboard puts no door in
         * front of its screens, and the console's writes record proposals a human
         * applies out of band. That is what keeps the recording stand valid while
         * the operator console is built, and it is why this is optional rather
         * than defaulted.
         */
        identityProvider: identityProviderSchema.optional(),
        peers: z
          .array(
            z
              .object({
                hostname: hostnameSchema,
                organization: tokenSchema,
                /**
                 * What to call this peer on screen. The officer approves who a
                 * peer is and what it is named in one signature, so a card for a
                 * peer whose own status page is unreachable — a blocked one, for
                 * instance — is still named from something that was approved
                 * rather than from the peer's own claim (SUP-1249).
                 */
                displayName: z.string().min(1).max(40),
                /**
                 * The role this organization's officer gives that peer —
                 * `laboratory`, `sponsor`, `clinic` (SUP-1428).
                 *
                 * Under the officer's signature beside `boundary.role`, which is
                 * the same statement about this deployment, because it is the
                 * organization's own word about who its peers are and never a
                 * peer's word about itself (SUP-1352). The node writes it into the
                 * `role` attribute of every `Cohort::Agent` it derives for an
                 * approved version of that host.
                 *
                 * Optional, because a pack signed before it existed carries none
                 * and such a pack still verifies and still runs: no policy
                 * dereferences `principal.role`, so its absence costs a label on a
                 * screen and never a decision.
                 */
                role: tokenSchema.optional(),
                cloud: tokenSchema,
                cloudBuild: tokenSchema,
              })
              .strict(),
          )
          .min(0),
        boundary: packBoundarySchema,
      })
      .loose(),
    trustSignature: z.string().min(1),
    /** Absent in a deployment with no model dependency; present in exactly those that have one. */
    credentials: packCredentialsSchema.optional(),
  })
  .loose()
  .superRefine((pack, ctx) => {
    const declaresModel = pack.trust.model !== undefined;
    if (declaresModel && pack.credentials?.modelApiKey === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['credentials', 'modelApiKey'],
        message:
          'is required: trust.model declares a model dependency, and the Router API key travels ' +
          'beside the signed trust section rather than inside it (SUP-1296)',
      });
    }
    if (!declaresModel && pack.credentials?.modelApiKey !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['credentials', 'modelApiKey'],
        message: 'is refused: this pack declares no trust.model, so there is nothing the key would be used for',
      });
    }
    /* The same rule for the other credential, in the other direction: a client
       secret is for an identity provider, and a pack that carries one while
       naming no provider is a pack somebody edited the wrong half of. The
       converse is *not* an error — a public client has no secret (ADR-010 §1.3)
       — so there is no check that a provider brings one. */
    if (pack.trust.identityProvider === undefined && pack.credentials?.oidcClientSecret !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['credentials', 'oidcClientSecret'],
        message:
          'is refused: this pack names no trust.identityProvider, so there is no client the secret would be used by',
      });
    }
    /* The state key is the one credential whose presence a signed field makes
       mandatory. A console that can apply a change is a console that writes a
       generation, and a generation written in clear on a volume outside the TEE
       is a boundary a host operator can rewrite — which is the whole of §3.2. */
    if (pack.trust.identityProvider !== undefined && pack.credentials?.stateKey === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['credentials', 'stateKey'],
        message:
          'is required: trust.identityProvider names a provider this organization authorizes changes through, ' +
          'and an applied change is written to a volume outside the TEE that the node seals under this key (ADR-010 §3.2)',
      });
    }
    if (pack.trust.identityProvider === undefined && pack.credentials?.stateKey !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['credentials', 'stateKey'],
        message:
          'is refused: this pack names no trust.identityProvider, so nothing on this deployment applies a change there would be state to seal for',
      });
    }
    if (pack.credentials !== undefined && Object.keys(pack.credentials).length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['credentials'],
        message: 'is empty: a pack with nothing to keep secret carries no credentials sibling at all',
      });
    }
  });

export type PolicySetManifest = z.infer<typeof policySetManifestSchema>;
export type PackModel = z.infer<typeof packModelSchema>;
export type PackGuardrails = z.infer<typeof packGuardrailsSchema>;
export type PackCredentials = z.infer<typeof packCredentialsSchema>;
export type PackBoundary = z.infer<typeof packBoundarySchema>;
export type OrganizationPack = z.infer<typeof organizationPackSchema>;
export type PackIdentityProvider = NonNullable<OrganizationPack['trust']['identityProvider']>;
