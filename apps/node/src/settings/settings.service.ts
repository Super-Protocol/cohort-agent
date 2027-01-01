import type {
  DataSourceSettings,
  IdentityProvider,
  ModelEndpointSettings,
  ModelSamplingSettings,
  OrganizationSettings,
  SettingsDocument,
} from '@cohort-agent/schemas';
import { settingsDocumentSchema } from '@cohort-agent/schemas';
import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import type { TokenValidator } from '../auth/token-validator.js';
import { CONSOLE_TOKEN_VALIDATOR } from '../auth/token-validator.provider.js';
import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import { OrganizationStateService } from '../state/organization-state.service.js';

/**
 * As much of {@link OrganizationStateService} as the settings need: the applied
 * document, and somewhere to hand the pack's generation 0.
 *
 * Narrowed to two members on purpose. The settings are derived from the pack and
 * from the chain and from nothing else, so a service that could reach the whole
 * state object could reach the signing key and the private store through it; and
 * a unit spec driving the model client against a pack-only deployment needs a
 * stand-in it can write in one line rather than a whole sealed state.
 */
export interface AppliedSettings {
  readonly settings: SettingsDocument | null;
  adoptSettings(settings: SettingsDocument): void;
}

/** The settings of a deployment that applies nothing: the pack's, always. */
export const PACK_SETTINGS_ONLY: AppliedSettings = { settings: null, adoptSettings: () => undefined };

/**
 * The settings this organization runs under, as the generation in force has them
 * (ADR-010 §5.2–5.4).
 *
 * The same shape as {@link BoundaryService}: generation 0 is the **pack**, every
 * later generation is a document the node signed on an authorized request, and
 * every reader asks this on each use rather than holding the answer. A reader
 * that cached would be a reader evaluating a model endpoint or a dataset the
 * operator has since changed.
 *
 * ## Generation 0 is derived, not stored
 *
 * The pack carries the model endpoint, the sampling numbers, the dataset pointer,
 * the display name and the identity provider under the officer's signature, and
 * it is re-read at every start. So generation 0's settings document is *computed*
 * from it here and handed to {@link OrganizationStateService.adoptSettings};
 * nothing is sealed for it. Only a change the console applied is a document on
 * the volume, which is what makes the officer's pack the anchor of the settings
 * exactly as it is the anchor of the boundary (§3.4).
 *
 * ## What is absent, and why absence is a value
 *
 * `model` and `sampling` are absent on a deployment with no model dependency —
 * the laboratories have none and must not be given one — and `identityProvider`
 * is absent on a deployment that applies nothing at all. Neither is defaulted:
 * the console draws a different screen for "this organization reaches no model"
 * than it would for "this organization reaches a model at an unset endpoint", and
 * a default would collapse the two.
 */
@Injectable()
export class SettingsService implements OnModuleInit {
  readonly #log = new Logger(SettingsService.name);

  constructor(
    @Inject(NODE_CONFIG) private readonly config: NodeConfig,
    @Inject(OrganizationStateService) private readonly state: AppliedSettings,
    @Inject(CONSOLE_TOKEN_VALIDATOR) private readonly validator: TokenValidator | null = null,
  ) {}

  onModuleInit(): void {
    // After the state service's own start, which Nest orders from the
    // constructor injection: a document the claim already carries wins, and this
    // hand-over is then a no-op.
    this.state.adoptSettings(this.fromPack());
    const settings = this.inForce;
    /* The validator is built from the **pack** — `AuthModule` is constructed
       before there is any applied state to read — and `reconfigure` has only ever
       been called from the apply itself. So a node that restarts after an officer
       moved the provider came back verifying against the old issuer, and now also
       attesting the old pin (§6a.1): applied on screen, unchanged in the lock,
       which is the defect `reconfigure`'s own docblock exists to prevent. The
       hand-over happens here because this is the first moment both documents are
       in view, and it is a no-op on every deployment that has applied none
       (`reconfigure` compares before it drops anything). */
    if (settings.identityProvider !== undefined) this.validator?.reconfigure(settings.identityProvider);
    this.#log.log(
      `settings of ${this.config.organization} at generation ${settings.generation}: dataset ${String(settings.dataSource.datasetId)}, model ${settings.model?.name ?? 'none'}`,
    );
  }

  /** The settings in force: the applied document, else the pack's own values. */
  get inForce(): SettingsDocument {
    return this.state.settings ?? this.fromPack();
  }

  /** What the agent asks the Router for, as the settings in force have it. */
  get model(): ModelEndpointSettings | undefined {
    return this.inForce.model;
  }

  /** The four numbers a completion is sampled with (`docs/local-agent.md`). */
  get sampling(): ModelSamplingSettings | undefined {
    return this.inForce.sampling;
  }

  /** The dataset this organization exchanges over, or `null`. */
  get dataSource(): DataSourceSettings {
    return this.inForce.dataSource;
  }

  /** The organization's own name, officers and export schedule. */
  get organization(): OrganizationSettings {
    return this.inForce.organizationSettings;
  }

  /**
   * The identity provider in force — the pack's, or the one an officer applied.
   *
   * This is what the token validator and the sign-in page read, and the reason
   * `GET /internal/console/identity-provider` serves it rather than the pack
   * directly: an officer who moved the organization to another realm moved the
   * door everybody signs in through, and a page still pointing at the old issuer
   * would send them somewhere the node no longer accepts a token from.
   */
  get identityProvider(): IdentityProvider | undefined {
    return this.inForce.identityProvider;
  }

  /**
   * Generation 0: the settings as the officer signed them into the pack.
   *
   * Every value here is read out of `trust`, which `TrustStore.load` verified the
   * officer's signature over before this process got a `NodeConfig` at all. The
   * officers list starts empty — the pack names no subject hashes, because a
   * subject hash is something a token produced and a pack is written before
   * anybody has signed in — and the export schedule starts off, because a
   * schedule nobody asked for is a schedule that would surprise an organization
   * by writing archives.
   */
  fromPack(): SettingsDocument {
    const { boundary, model, trust } = this.config;
    /* Read only where there is a model dependency at all, and that order matters:
       a deployment with no `trust.model` has no business asking its trust section
       about a model endpoint, and a unit spec builds a config with a model and no
       trust store to assert exactly that. */
    const endpoint = model === null ? null : (trust?.modelEndpoint ?? null);
    return settingsDocumentSchema.parse({
      version: '1',
      organization: this.config.organization,
      generation: 0,
      organizationSettings: {
        displayName: boundary.displayName,
        officers: [],
        export: { schedule: 'off', includePrivate: false },
      },
      // Both halves or neither: the endpoint a request goes to is in `trust.model`
      // and the host it is verified against is in `trust.modelEndpoint`, and a
      // settings document carrying one without the other would be a document the
      // model client could not act on.
      ...(model === null || endpoint === null
        ? {}
        : {
            model: {
              hostname: endpoint.hostname,
              cloud: endpoint.cloud,
              cloudBuild: endpoint.cloudBuild,
              basePath: model.basePath,
              name: model.name,
            },
            sampling: { ...model.sampling },
          }),
      dataSource: { datasetId: boundary.datasetId },
      ...(this.config.identityProvider === null ? {} : { identityProvider: this.config.identityProvider }),
      approvals: { fourEyes: false },
    } satisfies SettingsDocument);
  }
}
