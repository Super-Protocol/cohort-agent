import { sha256OfText } from '@cohort-agent/boundary';
import { SPAN } from '@cohort-agent/receipts';
import type {
  ChangeActor,
  ConsoleRole,
  IdentityProvider,
  KeyRotated,
  SettingsApplied,
  SettingsApply,
  SettingsDocument,
  SettingsSection,
} from '@cohort-agent/schemas';
import { keyRotatedSchema, settingsAppliedSchema } from '@cohort-agent/schemas';
import { Inject, Injectable, Logger } from '@nestjs/common';

import { declaredDatasetsOf } from '../agent/vocabulary.js';
import type { ConsoleActor } from '../auth/console-actor.js';
import { authenticationIsFresh, type TokenValidator } from '../auth/token-validator.js';
import { CONSOLE_TOKEN_VALIDATOR } from '../auth/token-validator.provider.js';
import { BoundaryService } from '../boundary/boundary.service.js';
import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import { NodeIdentityService } from '../identity/node-identity.service.js';
import { SessionRecorders } from '../receipts/session-recorders.service.js';
import { LedgerService } from '../state/ledger.service.js';
import { OrganizationStateService } from '../state/organization-state.service.js';
import { type PreparedRotation, SigningKeyService } from '../state/signing-key.service.js';
import { SettingsService } from './settings.service.js';

/**
 * The screen this change was drawn against is not the generation in force (409).
 *
 * Declared by `OrganizationStateService`, which owns the counter and is the only
 * place that can check it without a window, and re-exported here because this is
 * the service that answers the operator with it.
 */
export { StaleGeneration } from '../state/organization-state.service.js';

/** The role this section needs, which the caller does not hold (403). */
export class SectionForbidden extends Error {
  constructor(
    readonly requiredRole: ConsoleRole,
    readonly role: ConsoleRole,
    readonly reason: 'role' | 'stale-auth',
  ) {
    super(
      reason === 'role'
        ? `this section is changed by an ${requiredRole} and this token carries ${role}`
        : `this section is changed by an ${requiredRole} whose authentication is inside ten minutes`,
    );
    this.name = 'SectionForbidden';
  }
}

/**
 * Which role authorizes which section (ADR-010 appendix).
 *
 * Exported because it is served: the console draws its controls from
 * `editableBy` on the settings document rather than from a table of its own, so
 * there is one answer to "who may change this" and the enforcement point owns it.
 *
 * The split is a trust split and not a seniority one. Where the model endpoint is
 * and which digests are approved for it is of the same class as which cloud roots
 * are pinned; the numbers a completion is sampled with are not, and neither is
 * which of the datasets the officer already declared is bound. An operator may
 * move those and an officer is needed for the rest.
 */
export const SECTION_ROLE: Record<SettingsSection, ConsoleRole> = {
  organization: 'officer',
  'model.endpoint': 'officer',
  'model.sampling': 'operator',
  'data.source': 'operator',
  'identity.provider': 'officer',
};

/**
 * Applying a settings change, and rotating the signing key (ADR-010 §5.2–5.5).
 *
 * The same order the boundary apply uses, for the same reason: everything that
 * can fail runs before anything is in force, and the receipt is emitted only
 * after the generation is on the claim — so a published `settings.applied` is
 * always a receipt of settings that **are** in force, and a failure leaves the
 * previous document evaluating with nothing half-written.
 *
 *  1. **Authorize the section.** The route is reachable by an operator, because
 *     two of the five sections are an operator's; the other three are refused
 *     here with the role they need. An officer section additionally needs a fresh
 *     authentication, which is the same step-up the guard puts on an officer
 *     route (§1.2) — it cannot be on the route, because the route's role depends
 *     on the body.
 *  2. **Check the value against what is signed.** A dataset the entity set does
 *     not declare cannot be bound, and a model endpoint on a cloud with no pinned
 *     root cannot be reached; both are 422 with the field rather than a document
 *     applied into a deployment whose next call fails.
 *  3. **Compare and swap** on `baseGeneration`, which is one counter for the
 *     whole organization: a boundary apply, a peers apply and a settings apply
 *     all move it (§3.3).
 *  4. **Sign, record, publish.** The document is signed by the organization
 *     signing key into `settings/<g>.json`, the chain record links the generation
 *     to the one before it, and the receipt names the span the console puts on
 *     screen.
 *
 * What this cannot do: grant a role, change `approvals`, put a credential in a
 * signed document, or bind a dataset the officer did not declare. The first three
 * are refused by the schema — there is no section for them — and the fourth here.
 */
@Injectable()
export class SettingsApplyService {
  readonly #log = new Logger(SettingsApplyService.name);

  constructor(
    @Inject(NODE_CONFIG) private readonly config: NodeConfig,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(OrganizationStateService) private readonly state: OrganizationStateService,
    @Inject(BoundaryService) private readonly boundary: BoundaryService,
    @Inject(SigningKeyService) private readonly keys: SigningKeyService,
    @Inject(LedgerService) private readonly ledger: LedgerService,
    @Inject(SessionRecorders) private readonly recorders: SessionRecorders,
    @Inject(CONSOLE_TOKEN_VALIDATOR) private readonly validator: TokenValidator | null,
    @Inject(NodeIdentityService) private readonly identity: NodeIdentityService,
  ) {}

  /** The identity provider's approved digest, where the pack pins one (§6). */
  get #idpEvidenceDigest(): string | undefined {
    return this.config.identityProvider?.evidence?.digest;
  }

  /**
   * One section of the settings, applied.
   *
   * No lock here: the one that matters is `OrganizationStateService.#serialise`,
   * which holds the compare-and-swap on `baseGeneration` and the two sealed
   * writes inside it. A lock in this service made two settings applies safe and a
   * settings apply racing a boundary apply not — they move one counter, and only
   * its owner can guard it.
   */
  async apply(args: { request: SettingsApply; actor: ConsoleActor; token?: string }): Promise<SettingsApplied> {
    const { request, actor } = args;
    this.#authorize(request.section, actor);
    if (!this.state.durable) throw new SettingsUnavailable();

    const next = await this.#merge(request);
    const previousGeneration = this.state.inForce.generation;

    const reasonHash = await sha256OfText(request.reason);
    const { generation, document } = await this.state.appendSettings({
      baseGeneration: request.baseGeneration,
      settings: next,
      section: request.section,
      record: {
        name: SPAN.settingsApplied,
        at: new Date().toISOString(),
        actor: changeActorOf(actor, this.#idpEvidenceDigest),
        reasonHash,
      },
      reason: request.reason,
      ...(actor.displayName === undefined ? {} : { displayName: actor.displayName }),
      ...(args.token === undefined ? {} : { token: args.token }),
    });

    // Only now: the generation is on the claim, so this receipt is a receipt of
    // settings that **are** in force. The record is then re-sealed naming the
    // span, so a reader of the chain can find the very receipt in the ledger.
    const spanId = this.ledger.emit({
      name: SPAN.settingsApplied,
      attributes: {
        'settings.section': request.section,
        'change.generation': generation,
        'change.reason_hash': reasonHash,
        'policy.hash': this.boundary.policyHash,
        ...attributesOf(actor, this.#idpEvidenceDigest),
      },
    });
    await this.state.attachReceipt(generation, spanId);
    // The door follows the officer who moved it. Done after the generation is on
    // the claim and the receipt is written, so a node that failed mid-apply is
    // still verifying tokens against the issuer its applied state names.
    if (request.section === 'identity.provider') this.validator?.reconfigure(request.value);
    // The bundle carries the settings a session ran under beside the set it was
    // decided by (§5.2): the determinism claim of `docs/local-agent.md` is about
    // the sampling numbers, and a bundle without them is a bundle that claim
    // cannot be checked against.
    await this.recorders.recordSettings(document.settings);
    await this.recorders.recordProvenance(this.state.records);
    await this.ledger.flush();
    this.#log.log(
      `generation ${generation} of ${this.config.organization} applied ${request.section} (receipt ${spanId})`,
    );

    return settingsAppliedSchema.parse({
      generation,
      previousGeneration,
      section: request.section,
      receiptSpanId: spanId,
    } satisfies SettingsApplied);
  }

  /**
   * Rotate the organization signing key (ADR-010 §5.5).
   *
   * On the same lock as every other append, which is `OrganizationStateService`'s:
   * a rotation is a generation, and a change applied between the successor being
   * generated and the succession being recorded would be a document signed by a
   * key the chain does not yet know about.
   */
  async rotate(args: { reason: string; actor: ConsoleActor; token?: string }): Promise<KeyRotated> {
    const { actor } = args;
    if (!this.state.durable) throw new SettingsUnavailable();

    const reasonHash = await sha256OfText(args.reason);
    const previousKid = this.keys.key.kid;

    /*
     * The receipt is emitted **before** the record is signed here, which is the
     * one place in the apply paths that is not "sign, record, then receipt" — and
     * the reason is the succession itself.
     *
     * A rotation record carries two signatures, and the second is the retiring
     * key's. That key's private half is dropped the moment it is retired, by
     * design (`SigningKeyService.rotate`), so the record cannot be re-signed
     * afterwards the way `attachReceipt` re-signs a boundary generation — a
     * counter-signature carried across a re-sign would cover a record that no
     * longer exists, which is worse than no counter-signature at all. So the span
     * id is in the record from the start and the record is signed once.
     *
     * What that costs is a published `key.rotated` span for a rotation whose
     * record did not land — and the key is **not** in force in that case, because
     * `commit` runs after the record is on the claim (`appendRotation`). A reader
     * of the ledger sees a span with no record behind it, which is the honest
     * shape of "it was attempted and did not take".
     */
    let rotated: PreparedRotation | null = null;
    const { generation, signed } = await this.state.appendRotation({
      record: {
        name: SPAN.keyRotated,
        at: new Date().toISOString(),
        actor: changeActorOf(actor, this.#idpEvidenceDigest),
        reasonHash,
        previousKid,
      },
      receipt: (atGeneration) =>
        this.ledger.emit({
          name: SPAN.keyRotated,
          attributes: {
            'key.previous_kid': previousKid,
            'change.generation': atGeneration,
            'change.reason_hash': reasonHash,
            ...attributesOf(actor, this.#idpEvidenceDigest),
          },
        }),
      // Both signatures are made inside `rotate`, which is the only moment both
      // private halves exist in one process: the new key proves possession and
      // the old one proves that whoever held it authorized being succeeded.
      sign: async (canonical) => {
        rotated = await this.keys.rotate(async (key) => await this.keys.sign(canonical, key));
        return rotated;
      },
      reason: args.reason,
      ...(actor.displayName === undefined ? {} : { displayName: actor.displayName }),
      ...(args.token === undefined ? {} : { token: args.token }),
    });
    if (rotated === null) throw new Error('the succession was recorded and the signing key was not rotated');
    const { kid } = rotated as { kid: string };
    const spanId = signed.record.receiptSpanId as string;

    // The document a peer reads this node's signing key out of, rebuilt: it is
    // built once at start and the key it names has just moved, so a peer
    // observing the old kid would be recording a binding for a key that signs
    // nothing (ADR-010 §2.1).
    await this.identity.rebuild();
    await this.recorders.recordProvenance(this.state.records);
    await this.ledger.flush();
    this.#log.log(`generation ${generation} of ${this.config.organization} retired ${previousKid} for ${kid}`);

    return keyRotatedSchema.parse({ kid, previousKid, generation, receiptSpanId: spanId } satisfies KeyRotated);
  }

  /** The role a section needs, and the step-up an officer section needs with it. */
  #authorize(section: SettingsSection, actor: ConsoleActor): void {
    const required = SECTION_ROLE[section];
    if (RANK[actor.role] < RANK[required]) throw new SectionForbidden(required, actor.role, 'role');
    if (required === 'officer' && !authenticationIsFresh(actor)) {
      throw new SectionForbidden(required, actor.role, 'stale-auth');
    }
  }

  /**
   * The settings in force with this section replaced — the whole document, which
   * is what gets signed.
   *
   * Every section is checked against something that is **signed** and not against
   * a list this file keeps: the dataset against the entity set in force, the
   * endpoint's cloud against the roots the officer pinned. That is the same rule
   * the boundary compiler works under, and it is what makes a 422 here mean "your
   * officer has not approved this" rather than "this node does not support it".
   */
  async #merge(request: SettingsApply): Promise<SettingsDocument> {
    const current = this.settings.inForce;
    switch (request.section) {
      case 'organization':
        return { ...current, organizationSettings: request.value };
      case 'model.endpoint': {
        if (current.model === undefined) {
          throw new UncheckableSetting('model', 'this organization pack declares no model dependency');
        }
        /* Both halves of what verifying this endpoint needs, checked here rather
           than discovered at the next `agent.model.call`: the pinned root its
           evidence chain has to terminate in, and an approved digest for the
           hostname on that cloud build. Either missing is an endpoint this
           organization's officer has not approved — `PeerVerifier` would refuse it
           at `pin.root` or at `attestation.digest` — and an officer is owed that
           answer at apply time, with the field, rather than as a model outage. */
        if (this.config.trust.rootsFor(request.value.cloud).length === 0) {
          throw new UncheckableSetting(
            'model.cloud',
            `this organization pins no cloud root for ${request.value.cloud}, so an endpoint there could not be verified`,
          );
        }
        if (this.config.trust.approvedDigests(request.value.hostname, request.value.cloudBuild).length === 0) {
          throw new UncheckableSetting(
            'model.hostname',
            `this organization approves no deployment digest for ${request.value.hostname} on cloud build ${request.value.cloudBuild}, so its evidence could not be accepted`,
          );
        }
        return { ...current, model: request.value };
      }
      case 'model.sampling': {
        if (current.sampling === undefined) {
          throw new UncheckableSetting('sampling', 'this organization pack declares no model dependency');
        }
        return { ...current, sampling: request.value };
      }
      case 'data.source': {
        const { datasetId } = request.value;
        if (datasetId !== null && !this.#declaredDatasets().includes(datasetId)) {
          throw new UncheckableSetting(
            'datasetId',
            `the signed entity set declares no Cohort::Dataset "${datasetId}"; widening it is a boundary change`,
          );
        }
        return { ...current, dataSource: request.value };
      }
      case 'identity.provider':
        await this.#reachable(request.value);
        return { ...current, identityProvider: request.value };
    }
  }

  /**
   * That the issuer being applied is a provider that exists and agrees about who
   * it is (ADR-010 §1.2's issuer rule, applied one step earlier).
   *
   * The one apply in this service that can take the organization's own console
   * away from it: `TokenValidator.reconfigure` drops the key set, the sign-in page
   * is drawn from the new provider, and an officer who applied an unreachable
   * issuer or a typo has locked every role out — with re-anchoring the pack
   * through a listing redeploy as the only way back (§3.4). "Everything that can
   * fail runs before anything is in force" has to hold here too, so the discovery
   * document is fetched and held to the two things the node will check against it:
   * it names this very issuer, and it names a JWKS this node can read.
   *
   * What this cannot check is whether a token will ever carry the right audience
   * or the three role names — that needs somebody to sign in. So it is a 422 for
   * a provider that is not there, and not a promise that the realm is configured.
   */
  async #reachable(provider: IdentityProvider): Promise<void> {
    const discovery = new URL('.well-known/openid-configuration', `${provider.issuer.replace(/\/?$/, '/')}`);
    let document: { issuer?: unknown; jwks_uri?: unknown };
    try {
      const response = await fetch(discovery, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
      });
      if (!response.ok) {
        throw new Error(`${discovery.href} answered ${response.status}`);
      }
      document = (await response.json()) as { issuer?: unknown; jwks_uri?: unknown };
    } catch (cause) {
      throw new UncheckableSetting(
        'identityProvider.issuer',
        `${discovery.href} could not be read, so this issuer cannot be applied: ${cause instanceof Error ? cause.message : String(cause)}`,
      );
    }

    if (document.issuer !== provider.issuer) {
      // `iss` is compared by equality and never by prefix (§1.2), so a provider
      // that disagrees with the pack about who it is has nothing more to say — and
      // this is where that is cheap to find out.
      throw new UncheckableSetting(
        'identityProvider.issuer',
        `${discovery.href} names ${String(document.issuer)} as its issuer, which is not the value being applied`,
      );
    }
    if (typeof document.jwks_uri !== 'string' || document.jwks_uri === '') {
      throw new UncheckableSetting(
        'identityProvider.issuer',
        `${discovery.href} names no jwks_uri, so no token from this issuer could be verified`,
      );
    }
    try {
      const keys = await fetch(document.jwks_uri, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
      });
      if (!keys.ok) throw new Error(`${document.jwks_uri} answered ${keys.status}`);
    } catch (cause) {
      throw new UncheckableSetting(
        'identityProvider.issuer',
        `the key set at ${document.jwks_uri} could not be read: ${cause instanceof Error ? cause.message : String(cause)}`,
      );
    }
  }

  /** The datasets the entity set **in force** declares, which is what Cedar decides on. */
  #declaredDatasets(): readonly string[] {
    return declaredDatasetsOf(this.boundary.engine.entityStore.entities as readonly unknown[]).map(
      (dataset) => dataset.datasetId,
    );
  }
}

/** This deployment applies nothing: its pack names no identity provider. */
export class SettingsUnavailable extends Error {
  readonly reason = 'no-identity-provider';
  constructor() {
    super(
      'this organization pack names no trust.identityProvider, so its settings are the pack’s and the console applies nothing',
    );
    this.name = 'SettingsUnavailable';
  }
}

/** A value the signed set or the pinned roots make uncheckable (422). */
export class UncheckableSetting extends Error {
  constructor(
    readonly field: string,
    message: string,
  ) {
    super(message);
    this.name = 'UncheckableSetting';
  }
}

const RANK: Record<ConsoleRole, number> = { viewer: 0, operator: 1, officer: 2 };

/**
 * What the pre-flight allows the provider, before it counts as unreachable.
 *
 * The same five seconds `TokenValidator` gives discovery on a verify, because it
 * is the same question asked of the same endpoint: a provider slower than this is
 * one the console would be unusable against anyway.
 */
const DISCOVERY_TIMEOUT_MS = 5_000;

/** The actor, as the published receipt carries them (§2.3). */
function attributesOf(
  actor: ConsoleActor,
  idpEvidenceDigest: string | undefined,
): Record<string, string | number | boolean | string[]> {
  return {
    'actor.role': actor.role,
    'actor.subject_hash': actor.subjectHash,
    'actor.token_hash': actor.tokenHash,
    ...(actor.jti === undefined ? {} : { 'actor.token_jti': actor.jti }),
    ...(actor.authTime === undefined ? {} : { 'actor.auth_time': actor.authTime.toISOString() }),
    'idp.issuer': actor.issuer,
    ...(actor.kid === undefined ? {} : { 'idp.kid': actor.kid }),
    ...(actor.acr === undefined ? {} : { 'actor.acr': actor.acr }),
    ...(actor.amr === undefined ? {} : { 'actor.amr': [...actor.amr] }),
    ...(idpEvidenceDigest === undefined ? {} : { 'idp.evidence_digest': idpEvidenceDigest }),
  };
}

/** The same actor, as the durable record keeps them. */
function changeActorOf(actor: ConsoleActor, idpEvidenceDigest: string | undefined): ChangeActor {
  return {
    subjectHash: actor.subjectHash,
    role: actor.role,
    tokenHash: actor.tokenHash,
    ...(actor.jti === undefined ? {} : { tokenJti: actor.jti }),
    ...(actor.authTime === undefined ? {} : { authTime: actor.authTime.toISOString() }),
    ...(actor.acr === undefined ? {} : { acr: actor.acr }),
    ...(actor.amr === undefined ? {} : { amr: [...actor.amr] }),
    issuer: actor.issuer,
    ...(actor.kid === undefined ? {} : { idpKid: actor.kid }),
    ...(idpEvidenceDigest === undefined ? {} : { idpEvidenceDigest }),
  };
}
