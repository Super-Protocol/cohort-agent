import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { hashedIdentifier, PSEUDONYM } from './cohort-identifiers.js';

/**
 * A laboratory's dataset: pseudonymous identifiers, one per line.
 *
 * Not served over MCP and never read by the agent — `records-mcp` is inert in an organization
 * whose dataset holds no notes, and says so (`dataset.provider.ts`). The only thing that reads
 * this file is the PSI party, which is why it is loaded here in `node` rather than there.
 *
 * The file is part of the attested image and every file under `data/synthetic/` carries the
 * `SYNTHETIC DATA` header (ADR-007 item 8). This enforces that at run time as well as in CI: a
 * laboratory set without the header is a set whose provenance this deployment cannot vouch for,
 * and it refuses to load rather than intersect against it.
 */

export const IDENTIFIER_FILE = 'identifiers.txt';
const SYNTHETIC_HEADER = 'SYNTHETIC DATA';

export class IdentifierSetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IdentifierSetError';
  }
}

export interface IdentifierSet {
  /** Where it was read from, for a log line and nothing else. */
  readonly directory: string;
  /** How many pseudonyms the file lists. Public in every PSI protocol (architecture 5.4). */
  readonly size: number;
  /** The protocol inputs: lower-case sha-256 digests, distinct and sorted. */
  readonly identifiers: readonly string[];
}

/**
 * Whether `directory` is a dataset of identifiers rather than of notes.
 *
 * Existence only, the way `holdsNotes` asks the same question. Reading the file here and treating
 * every failure as "not an identifier set" would make the refusal below unreachable: a set this
 * node cannot read — wrong mode, a directory where a file belongs — would leave it booting healthy
 * and refusing every round by role, which reads as a laboratory that was never asked.
 */
export function holdsIdentifiers(directory: string): boolean {
  return existsSync(join(directory, IDENTIFIER_FILE));
}

export function loadIdentifierSet(directory: string): IdentifierSet {
  const path = join(directory, IDENTIFIER_FILE);
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (cause) {
    throw new IdentifierSetError(`${path} cannot be read: ${(cause as Error).message}`);
  }

  const lines = raw.split('\n');
  const comments = lines.filter((line) => line.startsWith('#'));
  if (!comments.some((line) => line.includes(SYNTHETIC_HEADER))) {
    throw new IdentifierSetError(`${path} carries no ${SYNTHETIC_HEADER} header`);
  }

  const seen = new Set<string>();
  const identifiers = new Set<string>();
  for (const [index, line] of lines.entries()) {
    const value = line.trim();
    if (value === '' || value.startsWith('#')) continue;
    if (!PSEUDONYM.test(value)) {
      // Never the offending value: this file is the one thing in a laboratory deployment that
      // holds per-patient data, and a log line is not a safe place for a line of it.
      throw new IdentifierSetError(`${path} line ${index + 1} is not a pseudonymous identifier`);
    }
    if (seen.has(value)) {
      throw new IdentifierSetError(`${path} lists the same identifier twice`);
    }
    seen.add(value);
    identifiers.add(hashedIdentifier(value));
  }

  if (identifiers.size === 0) {
    throw new IdentifierSetError(`${path} lists no identifiers`);
  }
  return { directory, size: identifiers.size, identifiers: [...identifiers].sort() };
}
