import type { ConsoleDataSources, ConsoleSettings, IdentityProvider } from '@cohort-agent/schemas';
import { consoleDataSourcesSchema, consoleSettingsSchema } from '@cohort-agent/schemas';
import { Inject, Injectable, Logger } from '@nestjs/common';

import { RECORDS, type RecordsPort } from '../agent/records.client.js';
import { declaredDatasetsOf } from '../agent/vocabulary.js';
import { BoundaryService } from '../boundary/boundary.service.js';
import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import { IdentifierSetProvider } from '../psi/identifier-set.provider.js';
import { OrganizationStateService } from '../state/organization-state.service.js';
import { SettingsService } from './settings.service.js';
import { SECTION_ROLE } from './settings-apply.service.js';

/**
 * The two documents the settings and data-source screens read (ADR-010 §5.2–5.4).
 *
 * Composed at request time from the settings in force, the chain, the signed
 * entity set and — for the datasets — the records server's own answer over MCP.
 * Nothing is cached, for the reason `SessionViewService` caches nothing: a value
 * has to disappear from the document when the state behind it disappears, or the
 * dashboard's rule that absence renders as absence is a rule about a stale copy.
 */
@Injectable()
export class SettingsViewService {
  readonly #log = new Logger(SettingsViewService.name);

  constructor(
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(OrganizationStateService) private readonly state: OrganizationStateService,
    @Inject(BoundaryService) private readonly boundary: BoundaryService,
    @Inject(RECORDS) private readonly records: RecordsPort,
    @Inject(IdentifierSetProvider) private readonly identifiers: IdentifierSetProvider,
    @Inject(NODE_CONFIG) private readonly config: NodeConfig,
  ) {}

  /**
   * The identity provider in force, for the sign-in page and for `whoami`.
   *
   * `undefined` on a deployment whose pack names none, which is a different claim
   * from "the provider has no issuer" and draws a different screen (§1.3).
   */
  get identityProvider(): IdentityProvider | undefined {
    return this.settings.identityProvider;
  }

  /** `GET /internal/console/settings` — the document in force and its history. */
  page(now: Date = new Date()): ConsoleSettings {
    return consoleSettingsSchema.parse({
      version: '1',
      observedAt: now.toISOString(),
      generation: this.state.inForce.generation,
      // A deployment whose pack names no provider applies nothing: its settings
      // are the pack's and the screen says so rather than drawing controls whose
      // write answers 404.
      editable: this.state.durable,
      editableBy: SECTION_ROLE,
      settings: this.settings.inForce,
      history: this.state.settingsHistory(),
    } satisfies ConsoleSettings);
  }

  /**
   * `GET /internal/console/data-sources` — the datasets an operator may bind.
   *
   * The server's list joined to the signed entity set, and the join is served per
   * row rather than used as a filter: an operator who cannot find the dataset
   * they were told to bind is owed "this exists and your boundary does not
   * declare it" and not an empty list. A dataset the set declares and the server
   * does not hold is listed too — the Clinic's pack can name a corpus a records
   * server with no dataset pointer is inert about, and "declared, not served" is
   * the honest state of that.
   *
   * A deployment with no records server answers `available: false` with whatever
   * the entity set declares. That is Pharma and the laboratories, and it is a
   * configuration state rather than a fault — so is a records server that is
   * momentarily unreachable, which is logged and reported the same way rather
   * than failing the screen.
   *
   * MCP is not the only reader a dataset has, and a document that said so only
   * about notes was the reason this screen called every laboratory's own binding
   * "declared, not served" (SUP-1425). A laboratory's dataset is a pseudonymous
   * identifier set, read by the PSI party inside the perimeter and never listed
   * over MCP (SUP-1246) — so the row for *this deployment's own* dataset carries
   * `identifierCount` where `node` loaded one, and what a reader is told is the
   * reader it has rather than the absence of the other one.
   */
  async dataSources(now: Date = new Date()): Promise<ConsoleDataSources> {
    const declared = declaredDatasetsOf(this.boundary.engine.entityStore.entities as readonly unknown[]);
    const served = await this.#served();
    const identifiers = this.identifiers.set;
    /* Which dataset the set that `node` loaded *is*: the pack's own pointer, and
       the pack's token rather than the last segment of the directory it resolved
       to — the directory may be an override in development and in the suites, and a
       document keyed on it would name a dataset the signed entity set does not. */
    const identifierDataset = identifiers === null ? null : (this.config.boundary.datasetId ?? null);

    const ids = [
      ...new Set([
        ...declared.map((entry) => entry.datasetId),
        ...served.map((entry) => entry.datasetId),
        ...(identifierDataset === null ? [] : [identifierDataset]),
      ]),
    ];
    return consoleDataSourcesSchema.parse({
      version: '1',
      observedAt: now.toISOString(),
      available: served.length > 0,
      bound: this.settings.dataSource.datasetId,
      datasets: ids.sort().map((datasetId) => {
        const entity = declared.find((entry) => entry.datasetId === datasetId);
        const dataset = served.find((entry) => entry.datasetId === datasetId);
        return {
          datasetId,
          declaredInBoundary: entity !== undefined,
          // The signed entity's attributes where it declares the dataset, because
          // those are what Cedar decides on; the server's own view where it does
          // not, so a row for an undeclared dataset still says what it is.
          attributeClasses: [...(entity?.attributeClasses ?? [])],
          synthetic: entity?.synthetic ?? dataset?.synthetic ?? false,
          ...(dataset?.noteCount === undefined ? {} : { noteCount: dataset.noteCount }),
          ...(identifiers !== null && datasetId === identifierDataset ? { identifierCount: identifiers.size } : {}),
        };
      }),
    } satisfies ConsoleDataSources);
  }

  /** What the records server lists, or nothing where there is none to ask. */
  async #served(): Promise<readonly { datasetId: string; synthetic: boolean; noteCount?: number }[]> {
    if (this.records.listDatasets === undefined) return [];
    try {
      return (await this.records.listDatasets()).datasets;
    } catch (cause) {
      this.#log.warn(`the records server did not list its datasets: ${cause instanceof Error ? cause.message : cause}`);
      return [];
    }
  }
}
