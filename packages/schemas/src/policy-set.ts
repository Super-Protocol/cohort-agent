import { z } from 'zod';

import { evidenceDigestSchema, hostnameSchema, sha256Schema, tokenSchema } from './common.js';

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
 * the officer's `trustSignature`, the API key included — architecture 1 puts the
 * key in the pack "and nowhere else", so there is no listing parameter for it and
 * no second signature to keep in step (ADR-007 item 6).
 *
 * The Router is a **model dependency, not a peer**: `requireHardwareBoundSigner`
 * is waived for this endpoint alone and the observed binding is recorded in every
 * `agent.model.call` receipt (ADR-004 item 6).
 */
export const packModelSchema = z
  .object({
    /** The OpenAI-compatible base path on the endpoint host, e.g. `/v1`. */
    basePath: z.string().regex(/^\/[a-z0-9/_-]*$/, 'must be an absolute path'),
    /** The model to ask for, as the Router names it, e.g. `qwen/qwen3-coder-next`. */
    name: z.string().min(1),
    /** The Router API key. One per deployment, minted by a human (SUP-1241). */
    apiKey: z.string().min(1),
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
 * As much of the pack as the node reads. `TrustStore.load` has already verified
 * the officer's signature over `trust` by the time this parses, so everything
 * here is signed; nothing in this schema may be read before that.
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
  })
  .loose();

export type PolicySetManifest = z.infer<typeof policySetManifestSchema>;
export type PackModel = z.infer<typeof packModelSchema>;
export type PackBoundary = z.infer<typeof packBoundarySchema>;
export type OrganizationPack = z.infer<typeof organizationPackSchema>;
