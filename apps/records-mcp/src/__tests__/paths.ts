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
