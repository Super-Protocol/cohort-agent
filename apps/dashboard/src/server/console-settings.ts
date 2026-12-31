import {
  type ConsoleDataSources,
  type ConsoleSettings,
  consoleDataSourcesSchema,
  consoleSettingsSchema,
  type KeyRotated,
  keyRotatedSchema,
  type Ledger,
  ledgerSchema,
  type SettingsApplied,
  settingsAppliedSchema,
} from '@cohort-agent/schemas';

import type { DashboardConfig } from './config';
import { type Written, write } from './console-write';
import { readDocument } from './node-source';

/**
 * The settings screens' half of the node's console surface (ADR-010 §5.2–5.5,
 * SUP-1405).
 *
 * Three reads and two writes, all on the node's loopback address, all carrying
 * the person's own access token.
 *
 * | Route | Role | Fills |
 * |---|---|---|
 * | `GET /internal/console/settings` | viewer | all three screens: the document in force, `editableBy`, and what has been changed |
 * | `GET /internal/console/data-sources` | **operator** | the datasets screen's list, joined to the signed entity set |
 * | `GET /internal/console/ledger` | viewer | the signing key in force and the ones it succeeded |
 * | `POST /internal/console/settings/apply` | operator, section decides the rest | one section, applied: signed, recorded, in force |
 * | `POST /internal/console/keys/rotate` | officer, fresh | the succession |
 *
 * ## `data-sources` is an operator's read, and absence is the screen for that
 *
 * The one read on this surface a **viewer** is refused, which is the appendix's
 * own split: it is the list behind a control, answered by asking the records
 * server over MCP, and a viewer already has the bound dataset on the settings
 * document. A 403 from it is read as an absent document like any other failed
 * read — `readDocument` throws `NodeRefused` only for a token the node will not
 * accept — so the screen draws the bound dataset and no list, rather than sending
 * a viewer to a door their sign-in is working at.
 *
 * ## What this container does not do on a write
 *
 * It does not parse the body, and it does not check the role, the freshness of
 * the authentication or the base generation. All of them are the node's
 * (`SettingsApplyService.#authorize` and the compare-and-swap inside
 * `OrganizationStateService`), and a copy of any of them here would be a second
 * enforcement point that can drift from the first. `console-write.ts` is the one
 * relay, and both writes below hand it `'stale-generation'` as the conflict a
 * bare 409 means: the generation counter is one counter for the whole
 * organization, so a settings screen drawn before somebody else's **boundary**
 * apply is stale too (§3.3).
 */

/** `GET /internal/console/settings` — the document in force, with `editableBy`. */
export async function readConsoleSettings(
  config: DashboardConfig,
  accessToken: string,
  fetcher: typeof fetch = fetch,
): Promise<ConsoleSettings | null> {
  return await readDocument(
    new URL('/internal/console/settings', config.nodeUrl),
    consoleSettingsSchema.parse.bind(consoleSettingsSchema),
    config,
    fetcher,
    accessToken,
  );
}

/**
 * `GET /internal/console/data-sources` — what the records server lists, joined
 * to the signed entity set.
 *
 * `null` covers three states the screen draws differently and the node tells
 * apart for it: a viewer, whose role this read is above; a deployment with no
 * records server, which answers `available: false` rather than failing; and a
 * node that did not answer. Only the first two reach a screen with a list on it.
 */
export async function readDataSources(
  config: DashboardConfig,
  accessToken: string,
  fetcher: typeof fetch = fetch,
): Promise<ConsoleDataSources | null> {
  return await readDocument(
    new URL('/internal/console/data-sources', config.nodeUrl),
    consoleDataSourcesSchema.parse.bind(consoleDataSourcesSchema),
    config,
    fetcher,
    accessToken,
  );
}

/**
 * `GET /internal/console/ledger` — the chain, for the signing key and its
 * predecessors.
 *
 * The one thing the organization screen needs that the settings document does
 * not carry: `signingKid`, `retiredSigningKids`, and the `key.rotated` records
 * that date each succession. The same records are published unauthenticated at
 * `/.well-known/cohort-agent/ledger/`; this is the console's own read of them.
 */
export async function readLedger(
  config: DashboardConfig,
  accessToken: string,
  fetcher: typeof fetch = fetch,
): Promise<Ledger | null> {
  return await readDocument(
    new URL('/internal/console/ledger', config.nodeUrl),
    ledgerSchema.parse.bind(ledgerSchema),
    config,
    fetcher,
    accessToken,
  );
}

/**
 * `POST /internal/console/settings/apply` — one section, applied.
 *
 * 200 and not 202: by the time this answers the settings **are** the new ones —
 * the generation is on the state volume, the receipt is in the published ledger
 * and the next model call reads the new document.
 */
export async function applySettings(
  config: DashboardConfig,
  accessToken: string,
  body: unknown,
  fetcher: typeof fetch = fetch,
): Promise<Written<SettingsApplied>> {
  return await write(
    new URL('/internal/console/settings/apply', config.nodeUrl),
    body,
    accessToken,
    settingsAppliedSchema.parse.bind(settingsAppliedSchema),
    fetcher,
    'stale-generation',
  );
}

/**
 * `POST /internal/console/keys/rotate` — the succession.
 *
 * It takes a generation of its own and carries both keys' signatures, so it is
 * refused with the same 409 a settings apply is when the counter has moved — and
 * it is an officer's write with the same step-up on it, which the node checks on
 * the route (`@RequiresRole('officer', { fresh: true })`).
 */
export async function rotateKey(
  config: DashboardConfig,
  accessToken: string,
  body: unknown,
  fetcher: typeof fetch = fetch,
): Promise<Written<KeyRotated>> {
  return await write(
    new URL('/internal/console/keys/rotate', config.nodeUrl),
    body,
    accessToken,
    keyRotatedSchema.parse.bind(keyRotatedSchema),
    fetcher,
    'stale-generation',
  );
}
