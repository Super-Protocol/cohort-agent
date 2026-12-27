import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Where the notes are and where to listen.
 *
 * The dataset pointer comes from the organization pack: `COHORT_PACK_FILE` plus
 * `COHORT_DATA_ROOT`, both the same in every deployment, with the pack's
 * `datasetId` choosing a directory of the corpus in this container's own image.
 * It is absent in a deployment that holds no dataset — Pharma and the
 * laboratories — and the server is then inert by design (architecture 1.1), which
 * is a configuration state and not an error. `COHORT_DATASET_DIR` overrides both,
 * for development and for the suites.
 */
export interface RecordsConfig {
  readonly datasetDirectory: string | null;
  readonly host: string;
  readonly port: number;
}

export class RecordsConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RecordsConfigError';
  }
}

export const RECORDS_CONFIG = Symbol('RECORDS_CONFIG');

export function loadRecordsConfig(env: NodeJS.ProcessEnv = process.env): RecordsConfig {
  return {
    datasetDirectory: datasetDirectoryOf(env),
    // The Pod network, not the Ingress: `node` reaches this over localhost inside
    // the same Pod and nothing else may reach it at all (ADR-004 item 5).
    host: env.RECORDS_MCP_HOST ?? '127.0.0.1',
    port: integer(env.RECORDS_MCP_PORT, 8082, 'RECORDS_MCP_PORT'),
  };
}

/**
 * Which directory of the image's corpus this deployment serves.
 *
 * Two ways, and the order matters. `COHORT_DATASET_DIR` is the explicit one, for development and
 * for the suites. On a deployment the pointer comes from the **pack**, because that is where
 * everything organization-specific lives: a chart value naming the dataset would be rendered into
 * the manifest, every role would then attest to a different digest, and "approved digest" would
 * mean "approved role deployment" (ADR-007 item 6). So the chart gives every container the same
 * two values — the pack file and the corpus root — and the pack is what differs.
 *
 * The officer's signature over the pack is **not** checked here, and that is deliberate rather
 * than overlooked: the directory this selects is inside this container's own attested image, every
 * file in it is synthetic and header-marked, and the component that *acts* on what it reads —
 * `node` — is the one that refuses to start on a pack it cannot verify. The worst a forged pointer
 * achieves is serving one attested synthetic corpus instead of another.
 */
function datasetDirectoryOf(env: NodeJS.ProcessEnv): string | null {
  const explicit = env.COHORT_DATASET_DIR;
  if (explicit !== undefined && explicit !== '') return explicit;

  const packFile = env.COHORT_PACK_FILE;
  const dataRoot = env.COHORT_DATA_ROOT;
  if (packFile === undefined || packFile === '' || dataRoot === undefined || dataRoot === '') return null;

  let pack: unknown;
  try {
    pack = JSON.parse(readFileSync(packFile, 'utf8'));
  } catch (cause) {
    throw new RecordsConfigError(`${packFile} cannot be read: ${(cause as Error).message}`);
  }
  const datasetId = (pack as { trust?: { boundary?: { datasetId?: unknown } } }).trust?.boundary?.datasetId;
  if (datasetId === null || datasetId === undefined) return null;
  if (typeof datasetId !== 'string' || !/^[a-z0-9][a-z0-9._:-]{0,63}$/.test(datasetId)) {
    throw new RecordsConfigError(`${packFile} names a dataset this server will not look for`);
  }
  // `join` and not interpolation: a dataset id is a boundary token, which cannot contain a path
  // separator or a dot segment, and `join` keeps that true rather than relying on it.
  return join(dataRoot, datasetId);
}

function integer(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) {
    throw new RecordsConfigError(`${name} must be a non-negative integer, got ${raw}`);
  }
  return value;
}
