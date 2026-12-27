import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Repository root, from `apps/records-mcp/src/__tests__`. */
export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

export const CLINIC_DATASET = join(repoRoot, 'data', 'synthetic', 'clinic');
