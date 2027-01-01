import {
  type ConsolePeers,
  consolePeersSchema,
  type PeerInspection,
  type PeersApplied,
  peerInspectionSchema,
  peersAppliedSchema,
  type RootImported,
  rootImportedSchema,
} from '@cohort-agent/schemas';

import type { DashboardConfig } from './config';
import { type Written, write } from './console-write';
import { readDocument } from './node-source';

/**
 * The peers screen's half of the node's console surface (ADR-010 §4.4,
 * SUP-1381 and SUP-1419).
 *
 * One read and three writes, all on the node's loopback address, all carrying the
 * person's own access token. The read follows the rule every read on this surface
 * follows (`readDocument`): a document that did not arrive is **absent** and the
 * screen renders the absence, while a 401 or a 403 that names no role is
 * `NodeRefused` and thrown, because that is a fact about the person and has a
 * screen of its own in front of the door.
 *
 * | Route | Role | Fills |
 * |---|---|---|
 * | `GET /internal/console/peers` | viewer | the applied approvals, what is open with each, and the trust chain's history |
 * | `POST /internal/console/peers/inspect` | **officer** | what a host says it is: the four checks, the digest observed, the identity document |
 * | `POST /internal/console/peers/apply` | officer, fresh | add, approve, revoke — one generation, one receipt |
 * | `POST /internal/console/roots/import` | officer, fresh | the pinned-root document the command-line tool wrote |
 *
 * ## Inspecting is an officer's read, and it is still a write on this side
 *
 * `inspect` applies nothing — that is the whole point of it — and it goes through
 * `console-write.ts` anyway, because what it needs is the refusal machinery and
 * not the absence rule: a host that did not answer is a state the screen draws
 * ("that host did not answer"), and a 403 on it is a role rather than the door.
 * A reader who saw `readDocument` here would have to guess which of those an empty
 * answer was.
 *
 * ## Why all three writes name `stale-trust`
 *
 * The 409 this surface answers carries the **trust** generation in force
 * (`StaleTrust` in `peers-apply.service.ts`), which is the number an apply
 * compares against. It is not the boundary's meaning hash and not the settings
 * counter, so a bare 409 on these routes means that one and the relay says which
 * rather than letting the fallback decide.
 */

/** `GET /internal/console/peers` — the applied approvals, what is open, the history. */
export async function readConsolePeers(
  config: DashboardConfig,
  accessToken: string,
  fetcher: typeof fetch = fetch,
): Promise<ConsolePeers | null> {
  return await readDocument(
    new URL('/internal/console/peers', config.nodeUrl),
    consolePeersSchema.parse.bind(consolePeersSchema),
    config,
    fetcher,
    accessToken,
  );
}

/**
 * `POST /internal/console/peers/inspect` — what a host is running, with nothing
 * applied.
 *
 * 200 and not 202: by the time it answers, the node has opened a pinned channel
 * to that host, fetched its evidence and its identity document and run the checks
 * it can run. Which is why this takes the write timeout and not the board's
 * two-second poll.
 */
export async function inspectPeer(
  config: DashboardConfig,
  accessToken: string,
  body: unknown,
  fetcher: typeof fetch = fetch,
): Promise<Written<PeerInspection>> {
  return await write(
    new URL('/internal/console/peers/inspect', config.nodeUrl),
    body,
    accessToken,
    peerInspectionSchema.parse.bind(peerInspectionSchema),
    fetcher,
    'stale-trust',
  );
}

/** `POST /internal/console/peers/apply` — validate, sign, record, switch, close. */
export async function applyPeers(
  config: DashboardConfig,
  accessToken: string,
  body: unknown,
  fetcher: typeof fetch = fetch,
): Promise<Written<PeersApplied>> {
  return await write(
    new URL('/internal/console/peers/apply', config.nodeUrl),
    body,
    accessToken,
    peersAppliedSchema.parse.bind(peersAppliedSchema),
    fetcher,
    'stale-trust',
  );
}

/**
 * `POST /internal/console/roots/import` — the pinned-root document, verbatim.
 *
 * The console does not read a field of it and does not re-author it: pinning a
 * root is a decision taken outside with `cohort-agent policy pin-root`, and this
 * relay forwards the file somebody chose together with the generation the screen
 * was drawn against. A dashboard that validated the document here would be a
 * second enforcement point in front of the one that cannot verify the quote
 * either (ADR-010 §4.4).
 */
export async function importRoot(
  config: DashboardConfig,
  accessToken: string,
  body: unknown,
  fetcher: typeof fetch = fetch,
): Promise<Written<RootImported>> {
  return await write(
    new URL('/internal/console/roots/import', config.nodeUrl),
    body,
    accessToken,
    rootImportedSchema.parse.bind(rootImportedSchema),
    fetcher,
    'stale-trust',
  );
}
