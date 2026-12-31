import {
  type BoundaryApplied,
  type BoundaryPreviewed,
  boundaryAppliedSchema,
  boundaryPreviewedSchema,
  type ConsoleBoundary,
  consoleBoundarySchema,
} from '@cohort-agent/schemas';

import type { DashboardConfig } from './config';
import { type Written, write } from './console-write';
import { readDocument } from './node-source';

/**
 * The boundary editor's half of the node's console surface (ADR-010 §2,
 * SUP-1400).
 *
 * One read and two writes, all on the node's loopback address, all carrying the
 * person's own access token. The read follows the rule every other read on this
 * surface follows (`readDocument`): a document that did not arrive is **absent**,
 * and a 401 or 403 is `NodeRefused` and thrown, because that is a fact about the
 * person and has a screen of its own in front of the door.
 *
 * `GET /internal/console/ledger` is not read here, and that is a decision rather
 * than an omission: the ledger carries the organization's signed **records**, and
 * the change history draws every field it shows off `GET /internal/console/boundary`
 * (`history[]`), where the display name from the private store is. A second read
 * of the same chain would be a second answer to one question.
 *
 * The writes cannot follow it, and `console-write.ts` is where that lives: a
 * preview that failed and a preview the node refused are different answers, and
 * one of them has a next step on it. The two applies below hand it
 * `'stale-boundary'` as the conflict a bare 409 means, because on this pair of
 * routes the number in force is a meaning hash and not the shared generation
 * counter (ADR-010 §3.3).
 */

/** `GET /internal/console/boundary` — the sentence, the Cedar, the history. */
export async function readConsoleBoundary(
  config: DashboardConfig,
  accessToken: string,
  fetcher: typeof fetch = fetch,
): Promise<ConsoleBoundary | null> {
  return await readDocument(
    new URL('/internal/console/boundary', config.nodeUrl),
    consoleBoundarySchema.parse.bind(consoleBoundarySchema),
    config,
    fetcher,
    accessToken,
  );
}

/** `POST /internal/console/boundary/preview` — compiled, hashed, nothing written. */
export async function previewBoundary(
  config: DashboardConfig,
  accessToken: string,
  body: unknown,
  fetcher: typeof fetch = fetch,
): Promise<Written<BoundaryPreviewed>> {
  return await write(
    new URL('/internal/console/boundary/preview', config.nodeUrl),
    body,
    accessToken,
    boundaryPreviewedSchema.parse.bind(boundaryPreviewedSchema),
    fetcher,
    'stale-boundary',
  );
}

/** `POST /internal/console/boundary/apply` — compile, validate, sign, record, switch. */
export async function applyBoundary(
  config: DashboardConfig,
  accessToken: string,
  body: unknown,
  fetcher: typeof fetch = fetch,
): Promise<Written<BoundaryApplied>> {
  return await write(
    new URL('/internal/console/boundary/apply', config.nodeUrl),
    body,
    accessToken,
    boundaryAppliedSchema.parse.bind(boundaryAppliedSchema),
    fetcher,
    'stale-boundary',
  );
}
