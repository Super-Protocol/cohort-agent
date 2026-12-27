/**
 * Where the notes are and where to listen.
 *
 * `COHORT_DATASET_DIR` is the dataset pointer from the organization pack, rendered
 * into the Pod by the chart. It is absent in a deployment that holds no dataset —
 * Pharma and the laboratories — and the server is then inert by design
 * (architecture 1.1), which is a configuration state and not an error.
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
  const directory = env.COHORT_DATASET_DIR;
  return {
    datasetDirectory: directory === undefined || directory === '' ? null : directory,
    // The Pod network, not the Ingress: `node` reaches this over localhost inside
    // the same Pod and nothing else may reach it at all (ADR-004 item 5).
    host: env.RECORDS_MCP_HOST ?? '127.0.0.1',
    port: integer(env.RECORDS_MCP_PORT, 8082, 'RECORDS_MCP_PORT'),
  };
}

function integer(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) {
    throw new RecordsConfigError(`${name} must be a non-negative integer, got ${raw}`);
  }
  return value;
}
