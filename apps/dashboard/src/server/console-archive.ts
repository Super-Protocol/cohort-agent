import { type SetImported, setImportedSchema } from '@cohort-agent/schemas';

import type { DashboardConfig } from './config';
import { refusalFrom, WRITE_TIMEOUT_MS, type WriteRefused, type Written, write } from './console-write';

/**
 * The organization screen's other half of the node's console surface: the archive
 * out, and the archive back in (ADR-010 §3.7, SUP-1429).
 *
 * | Route | Role | Is |
 * |---|---|---|
 * | `GET /internal/console/export` | officer | the archive, relayed to the browser as a download |
 * | `GET /internal/console/export?includePrivate=true` | officer, **fresh** | the same archive with the private store |
 * | `POST /internal/console/import` | officer, fresh | both chains back in force as a new generation here |
 *
 * Its own module rather than a third section of `console-settings.ts`, because
 * neither of these is what the rest of that file is: the export is the one thing
 * on this surface that is **not** parsed on the way through, and the import is not
 * a settings section — it has no `baseGeneration`, it moves both chains at once,
 * and what it is held to is the officer key of the pack this node runs with.
 *
 * What this container does not do on either: it does not check the role, the
 * freshness of the authentication or the archive. All three are the node's — the
 * route decorators, `StateArchiveService`'s own check on the private half, and the
 * whole verification an import runs — and a copy of any of them here would be a
 * second enforcement point that can drift from the first.
 */

/**
 * How long an export or an import may take.
 *
 * Not `config.requestTimeoutMs`, which is 2 s because it bounds a board poll: an
 * export reads the whole sealed chain and base64s the ledger bundle before it
 * answers, and an import verifies all of that on the way back in. The import gets
 * four times the ceiling an apply has because it is four applies' worth of work
 * and more — every key to its thumbprint, every record's signature, both chains
 * walked, and every generation's set through the loader a start uses (ADR-010
 * §3.7) — and a console that gave up at thirty seconds would leave somebody
 * looking at *the node did not answer* about an archive that was being verified.
 */
export const EXPORT_TIMEOUT_MS = WRITE_TIMEOUT_MS;
export const IMPORT_TIMEOUT_MS = 120_000;

/** The node's answer to an export: its own response, or its own refusal. */
export type ArchiveRead = { response: Response } | { refused: WriteRefused };

/**
 * `GET /internal/console/export` — the archive, relayed rather than read.
 *
 * The one document on this surface that is **not** parsed on the way through, and
 * the reason is the document: it is a file of signed records whose signatures are
 * checked over canonical text on the far side, and this container is a pipe
 * between the node that signed them and the node that will verify them. Parsing
 * and re-serialising here would put a Zod schema of this container's version
 * between the two — and a field this build does not know about is a field an
 * archive would cross the wire without. So the node's own bytes go to the
 * browser, and the node's own schema is the one that reads them back on import.
 *
 * A refusal is kept whole for the same reason a write's is: `?includePrivate=true`
 * is refused with 403 `stale-auth` behind an authentication older than ten
 * minutes, and that is the one answer the screen has a next step for. A read
 * folded into `null` would make it *the node did not answer*.
 *
 * Until SUP-1447 the refusal travelled this far and no further: the browser
 * followed the download as a navigation, so nothing it answered with reached the
 * screen and a refused download was indistinguishable from a button that did not
 * work. The relay's half was right all along; what changed is on the other side
 * of it (`lib/console-client.ts`).
 */
export async function readArchive(
  config: DashboardConfig,
  accessToken: string,
  includePrivate: boolean,
  fetcher: typeof fetch = fetch,
): Promise<ArchiveRead> {
  const url = new URL('/internal/console/export', config.nodeUrl);
  if (includePrivate) url.searchParams.set('includePrivate', 'true');

  let response: Response;
  try {
    response = await fetcher(url, {
      headers: { accept: 'application/json', authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(EXPORT_TIMEOUT_MS),
      cache: 'no-store',
    });
  } catch {
    return { refused: { status: 'unavailable', http: 503 } };
  }

  if (response.ok) return { response };
  return { refused: await refusalFrom(response, 'stale-generation') };
}

/**
 * `POST /internal/console/import` — the archive, back in force.
 *
 * The widest officer write there is and the one with the narrowest anchor:
 * generation 0 of the archive has to verify against the officer key of the pack
 * **this** node runs with, so the widest thing it can do is restore what this
 * organization's own officer signature already covers. An archive another officer
 * signed is a 422 with `field: officer`, which is why the refusal travels whole —
 * *it does not import* is useless beside the node's own sentence.
 */
export async function importArchive(
  config: DashboardConfig,
  accessToken: string,
  body: unknown,
  fetcher: typeof fetch = fetch,
): Promise<Written<SetImported>> {
  return await write(
    new URL('/internal/console/import', config.nodeUrl),
    body,
    accessToken,
    setImportedSchema.parse.bind(setImportedSchema),
    fetcher,
    'stale-generation',
    IMPORT_TIMEOUT_MS,
  );
}
