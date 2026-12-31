import { sha256OfText } from '@cohort-agent/boundary';
import { SPAN } from '@cohort-agent/receipts';
import type {
  ChangeActor,
  ConsoleRole,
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
import { SessionBundleService } from '../receipts/session-bundle.service.js';
import { LedgerService } from '../state/ledger.service.js';
import { OrganizationStateService } from '../state/organization-state.service.js';
import { SigningKeyService } from '../state/signing-key.service.js';
import { SettingsService } from './settings.service.js';

/** The screen this change was drawn against is not the generation in force (409). */
export class StaleGeneration extends Error {
  constructor(readonly currentGeneration: number) {
    super(`this organization is at generation ${currentGeneration}, which is not the one this change was drawn from`);
    this.name = 'StaleGeneration';
  }
}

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
  /**
   * One change at a time, for the reason the boundary apply is serialised: the
   * compare-and-swap is over the generation in force, and two concurrent changes
   * that read the same base would both pass it.
   *
   * The **same** chain as the boundary's would be better still and is not
   * possible without one lock across two services; what makes this safe is that
   * both end in `OrganizationStateService.append*`, which reads `inForce` and
   * writes `inForce + 1` synchronously up to its first `await`. A boundary apply
   * and a settings apply that interleaved would have the second refused by its
   * own compare-and-swap, which is the correct outcome for a screen drawn before
   * the other change landed.
   */
  #applying: Promise<unknown> = Promise.resolve();

  constructor(
    @Inject(NODE_CONFIG) private readonly config: NodeConfig,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(OrganizationStateService) private readonly state: OrganizationStateService,
    @Inject(BoundaryService) private readonly boundary: BoundaryService,
    @Inject(SigningKeyService) private readonly keys: SigningKeyService,
    @Inject(LedgerService) private readonly ledger: LedgerService,
    @Inject(SessionBundleService) private readonly bundle: SessionBundleService,
    @Inject(CONSOLE_TOKEN_VALIDATOR) private readonly validator: TokenValidator | null,
    @Inject(NodeIdentityService) private readonly identity: NodeIdentityService,
  ) {}

  /** The identity provider's approved digest, where the pack pins one (§6). */
  get #idpEvidenceDigest(): string | undefined {
    return this.config.identityProvider?.evidence?.digest;
  }

  async apply(args: { request: SettingsApply; actor: ConsoleActor; token?: string }): Promise<SettingsApplied> {
    const run = this.#applying.then(
      () => this.#apply(args),
      () => this.#apply(args),
    );
    this.#applying = run.catch(() => undefined);
    return await run;
  }

  async #apply(args: { request: SettingsApply; actor: ConsoleActor; token?: string }): Promise<SettingsApplied> {
    const { request, actor } = args;
    this.#authorize(request.section, actor);
    if (!this.state.durable) throw new SettingsUnavailable();

    const next = this.#merge(request);
    const previousGeneration = this.state.inForce.generation;
    if (request.baseGeneration !== previousGeneration) throw new StaleGeneration(previousGeneration);

    const reasonHash = await sha256OfText(request.reason);
    const { generation, document } = await this.state.appendSettings({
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
    await this.bundle.recordSettings(document.settings);
    await this.bundle.recordProvenance(this.state.records);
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
   * Serialised with the settings applies on the same chain, because a rotation is
   * a generation: a change applied between the new key being generated and the
   * succession being recorded would be a document signed by a key the chain does
   * not yet know about.
   */
  async rotate(args: { reason: string; actor: ConsoleActor; token?: string }): Promise<KeyRotated> {
    const run = this.#applying.then(
      () => this.#rotate(args),
      () => this.#rotate(args),
    );
    this.#applying = run.catch(() => undefined);
    return await run;
  }

  async #rotate(args: { reason: string; actor: ConsoleActor; token?: string }): Promise<KeyRotated> {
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
     * What that costs is the window a failed seal leaves: a published
     * `key.rotated` span for a rotation whose chain record did not land. The
     * rotation did happen in this process either way — the key is generated and
     * retired inside the signing step below — and a start that finds a chain with
     * no succession in it refuses loudly rather than signing on with a key no
     * document publishes.
     */
    let rotated: Awaited<ReturnType<SigningKeyService['rotate']>> | null = null;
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
        return { signature: rotated.signature, previousSignature: rotated.previousSignature };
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
    await this.bundle.recordProvenance(this.state.records);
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
  #merge(request: SettingsApply): SettingsDocument {
    const current = this.settings.inForce;
    switch (request.section) {
      case 'organization':
        return { ...current, organizationSettings: request.value };
      case 'model.endpoint': {
        if (current.model === undefined) {
          throw new UncheckableSetting('model', 'this organization pack declares no model dependency');
        }
        const roots = this.config.trust.rootsFor(request.value.cloud);
        if (roots.length === 0) {
          throw new UncheckableSetting(
            'model.cloud',
            `this organization pins no cloud root for ${request.value.cloud}, so an endpoint there could not be verified`,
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
        return { ...current, identityProvider: request.value };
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
