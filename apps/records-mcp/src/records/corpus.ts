import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The organization's notes, read once at start-up from the dataset directory the
 * pack points at.
 *
 * Nothing here ever leaves the Pod: `records-mcp` is reachable from `node` on the
 * Pod network only, and the one thing `node` may put on the boundary is a typed
 * `CohortResult` through the egress gateway (ADR-004 item 5).
 */
export interface Note {
  /** The Clinic's local reference, which is also the file name. */
  readonly noteId: string;
  readonly text: string;
  /** Lines of `text`, kept so a search can answer with the line it matched. */
  readonly lines: readonly string[];
}

export interface DatasetDescriptor {
  readonly datasetId: string;
  readonly synthetic: boolean;
  readonly organization: string;
  readonly corpusVersion: number;
  readonly noteCount: number;
  readonly notesDirectory: string;
}

export class DatasetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DatasetError';
  }
}

export interface Dataset {
  readonly descriptor: DatasetDescriptor;
  readonly notes: readonly Note[];
  note(noteId: string): Note | undefined;
}

const NOTE_ID = /^[A-Z]{2,8}-\d{4,8}$/;

/**
 * Whether `directory` is a dataset of **notes**.
 *
 * The packs point at a dataset each, and not every dataset is notes: the laboratories' are
 * pseudonymous identifier sets, read by the PSI party and not by MCP (SUP-1246). So a pointer to
 * one of those leaves this server inert the same way a missing pointer does — the image is the
 * same in all five organizations and only the Clinic has notes — while a descriptor that is
 * present and wrong stays an error, because that is a misconfiguration and not a role.
 */
export function holdsNotes(directory: string): boolean {
  return existsSync(join(directory, 'dataset.json'));
}

/**
 * Load the dataset in `directory`.
 *
 * Every file under `data/synthetic/` carries a `SYNTHETIC DATA` header (ADR-007
 * item 8) and this is where that rule is enforced at run time rather than only
 * in CI: a note without the header is a note whose provenance this deployment
 * cannot vouch for, and the server refuses to start rather than serve it.
 */
/**
 * Every dataset of notes in this image's corpus, descriptor only
 * (ADR-010 §5.3, the `list_datasets` tool).
 *
 * The **image's** corpus and not the organization's one bound dataset: what the
 * console's data-source screen asks for is which datasets an operator could bind,
 * and the answer is a property of the attested image rather than of the pack.
 * Every directory under the corpus root that holds a `dataset.json` is one;
 * anything else is skipped, which is how a laboratory's pseudonymous identifier
 * set stays out of a list of datasets this server serves (SUP-1246).
 *
 * Descriptors and never notes. Listing is not reading: the note count and the
 * corpus version are what a screen needs, and a tool that returned a note here
 * would be a second path out of the perimeter beside `read_note`.
 *
 * A descriptor that is present and malformed is **skipped with a reason** rather
 * than failing the list, which is the one place this file is lenient and is
 * deliberate: `loadDataset` refuses to start on the dataset this deployment
 * actually serves, and a sibling directory nobody bound must not be able to take
 * the console's screen down with it.
 */
export function listDatasets(corpusRoot: string): { datasets: DatasetDescriptor[]; skipped: string[] } {
  let entries: string[];
  try {
    entries = readdirSync(corpusRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch (cause) {
    throw new DatasetError(`${corpusRoot} cannot be read: ${(cause as Error).message}`);
  }

  const datasets: DatasetDescriptor[] = [];
  const skipped: string[] = [];
  for (const entry of entries) {
    const directory = join(corpusRoot, entry);
    if (!holdsNotes(directory)) continue;
    try {
      datasets.push(readDescriptor(directory));
    } catch (cause) {
      skipped.push(`${entry}: ${(cause as Error).message}`);
    }
  }
  return { datasets, skipped };
}

export function loadDataset(directory: string): Dataset {
  const descriptor = readDescriptor(directory);
  const notesRoot = join(directory, descriptor.notesDirectory);

  let files: string[];
  try {
    files = readdirSync(notesRoot)
      .filter((file) => file.endsWith('.txt'))
      .sort();
  } catch (cause) {
    throw new DatasetError(`${notesRoot} cannot be read: ${(cause as Error).message}`);
  }

  const notes: Note[] = [];
  for (const file of files) {
    const noteId = file.slice(0, -'.txt'.length);
    if (!NOTE_ID.test(noteId)) {
      throw new DatasetError(`${file} is not a record reference of the shape this dataset uses`);
    }
    const text = readFileSync(join(notesRoot, file), 'utf8');
    if (!text.startsWith('SYNTHETIC DATA')) {
      throw new DatasetError(`${file} does not start with the SYNTHETIC DATA header (ADR-007 item 8)`);
    }
    notes.push({ noteId, text, lines: text.split('\n') });
  }

  if (notes.length !== descriptor.noteCount) {
    throw new DatasetError(
      `dataset.json declares ${descriptor.noteCount} notes and ${notesRoot} holds ${notes.length}`,
    );
  }

  const byId = new Map(notes.map((note) => [note.noteId, note]));
  return { descriptor, notes, note: (noteId) => byId.get(noteId) };
}

function readDescriptor(directory: string): DatasetDescriptor {
  const path = join(directory, 'dataset.json');
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (cause) {
    throw new DatasetError(`${path} cannot be read: ${(cause as Error).message}`);
  }
  if (raw === null || typeof raw !== 'object') throw new DatasetError(`${path} is not a JSON object`);
  const value = raw as Record<string, unknown>;

  if (typeof value['SYNTHETIC DATA'] !== 'string') {
    throw new DatasetError(`${path} carries no "SYNTHETIC DATA" header (ADR-007 item 8)`);
  }
  if (value.synthetic !== true) {
    throw new DatasetError(`${path} does not declare synthetic: true; this application serves synthetic data only`);
  }
  for (const field of ['datasetId', 'organization', 'notesDirectory'] as const) {
    if (typeof value[field] !== 'string' || value[field] === '') throw new DatasetError(`${path}: ${field} is missing`);
  }
  for (const field of ['corpusVersion', 'noteCount'] as const) {
    if (!Number.isInteger(value[field])) throw new DatasetError(`${path}: ${field} must be an integer`);
  }

  return {
    datasetId: value.datasetId as string,
    synthetic: true,
    organization: value.organization as string,
    corpusVersion: value.corpusVersion as number,
    noteCount: value.noteCount as number,
    notesDirectory: value.notesDirectory as string,
  };
}
