import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Repository root, from `apps/records-mcp/src/__tests__`. */
export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

/**
 * The Clinic's note dataset, under the directory named by the id its pack declares
 * (`trust.boundary.datasetId`), which is how a pointer resolves with no mapping table.
 */
export const CLINIC_DATASET = join(repoRoot, 'data', 'synthetic', 'clinic-records');

/** A laboratory's dataset: pseudonymous identifiers, no notes. Served by the PSI party, not here. */
export const LAB_A_DATASET = join(repoRoot, 'data', 'synthetic', 'lab-a-assays');

/**
 * The image's corpus root — the parent every dataset directory sits under.
 *
 * What the chart gives every container as `COHORT_DATA_ROOT`, and what
 * `list_datasets` enumerates (ADR-010 §5.3).
 */
export const CORPUS_ROOT = join(repoRoot, 'data', 'synthetic');
