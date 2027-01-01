import { describe, expect, it } from 'vitest';

import type { RecordsPort } from '../agent/records.client.js';
import type { BoundaryService } from '../boundary/boundary.service.js';
import type { NodeConfig } from '../config/node-config.js';
import type { IdentifierSetProvider } from '../psi/identifier-set.provider.js';
import type { OrganizationStateService } from '../state/organization-state.service.js';
import type { SettingsService } from './settings.service.js';
import { SettingsViewService } from './settings-view.service.js';

/**
 * What the data-source document says about a dataset MCP does not list.
 *
 * Two readers exist inside a Pod and only one of them is MCP: the PSI party reads
 * a laboratory's pseudonymous identifier set, which the records server correctly
 * never lists because it serves notes (SUP-1246). A document that reported only
 * the note count made the console call every laboratory's own shipped binding
 * "declared, not served" and withhold the bind from it (SUP-1425), so the row for
 * this deployment's own dataset carries the reader it actually has.
 */
describe('the datasets document, where MCP is not the only reader', () => {
  const datasetEntity = (id: string, attributeClasses: readonly string[]) => ({
    uid: { type: 'Cohort::Dataset', id },
    attrs: { attributeClasses: [...attributeClasses], synthetic: true },
  });

  const view = (args: {
    entities: readonly unknown[];
    served: readonly { datasetId: string; synthetic: boolean; noteCount?: number }[];
    /** What `node` loaded, and the pack pointer it was loaded from. */
    identifiers: { datasetId: string; size: number } | null;
    bound: string | null;
  }): SettingsViewService =>
    new SettingsViewService(
      { dataSource: { datasetId: args.bound } } as unknown as SettingsService,
      {} as unknown as OrganizationStateService,
      { engine: { entityStore: { entities: args.entities } } } as unknown as BoundaryService,
      { listDatasets: async () => ({ datasets: [...args.served] }) } as unknown as RecordsPort,
      {
        set: args.identifiers === null ? null : { directory: '/data', size: args.identifiers.size, identifiers: [] },
      } as unknown as IdentifierSetProvider,
      { boundary: { datasetId: args.identifiers?.datasetId } } as unknown as NodeConfig,
    );

  /** Laboratory A, exactly as it ships. */
  const laboratory = () =>
    view({
      entities: [
        datasetEntity('clinic-records', ['age.band', 'dx.c50']),
        datasetEntity('lab-a-assays', ['lab-a.assay.result']),
      ],
      // The image's note corpus, which is the same in every role's container.
      served: [{ datasetId: 'clinic-records', synthetic: true, noteCount: 120 }],
      identifiers: { datasetId: 'lab-a-assays', size: 900 },
      bound: 'lab-a-assays',
    });

  it('reports the identifier set this deployment holds, with its size', async () => {
    const sources = await laboratory().dataSources();

    expect(sources.datasets).toContainEqual({
      datasetId: 'lab-a-assays',
      declaredInBoundary: true,
      attributeClasses: ['lab-a.assay.result'],
      synthetic: true,
      identifierCount: 900,
    });
  });

  /** The two readers are exclusive per row: the set holds no notes to count. */
  it('puts no note count on the identifier set and no identifier count on the notes', async () => {
    const sources = await laboratory().dataSources();
    const assays = sources.datasets.find((dataset) => dataset.datasetId === 'lab-a-assays');
    const records = sources.datasets.find((dataset) => dataset.datasetId === 'clinic-records');

    expect(assays?.noteCount).toBeUndefined();
    expect(records?.noteCount).toBe(120);
    expect(records?.identifierCount).toBeUndefined();
  });

  /**
   * Only this deployment's own pointer. The node loads one identifier set and
   * knows the size of nobody else's — a count on a peer's dataset would be a
   * number this console made up.
   */
  it('counts no identifiers on a dataset that is not this deployment’s own', async () => {
    const sources = await view({
      entities: [datasetEntity('lab-a-assays', ['lab-a.assay.result']), datasetEntity('lab-b-assays', [])],
      served: [],
      identifiers: { datasetId: 'lab-a-assays', size: 900 },
      bound: 'lab-a-assays',
    }).dataSources();

    expect(sources.datasets.find((dataset) => dataset.datasetId === 'lab-b-assays')?.identifierCount).toBeUndefined();
  });

  /** A deployment whose dataset is notes: the Clinic, and nothing changes there. */
  it('reports no identifier count at all where the node loaded no set', async () => {
    const sources = await view({
      entities: [datasetEntity('clinic-records', ['age.band'])],
      served: [{ datasetId: 'clinic-records', synthetic: true, noteCount: 120 }],
      identifiers: null,
      bound: 'clinic-records',
    }).dataSources();

    expect(sources.datasets.every((dataset) => dataset.identifierCount === undefined)).toBe(true);
  });

  /**
   * The row exists even where the officer's set does not declare it.
   *
   * The dataset this deployment is bound to and reads is the one row an operator
   * must never be left without: withholding it is what leaves a console with no
   * way back to the binding the deployment shipped with.
   */
  it('lists this deployment’s own dataset even where the signed set declares none', async () => {
    const sources = await view({
      entities: [],
      served: [],
      identifiers: { datasetId: 'lab-a-assays', size: 900 },
      bound: 'lab-a-assays',
    }).dataSources();

    expect(sources.datasets).toContainEqual({
      datasetId: 'lab-a-assays',
      declaredInBoundary: false,
      attributeClasses: [],
      synthetic: false,
      identifierCount: 900,
    });
  });
});
