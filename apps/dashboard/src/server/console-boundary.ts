import {
  type BoundaryApplied,
  type BoundaryPreviewed,
  boundaryAppliedSchema,
  boundaryPreviewedSchema,
  type ConsoleBoundary,
  consoleBoundarySchema,
  type Ledger,
  ledgerSchema,
} from '@cohort-agent/schemas';

import type { DashboardConfig } from './config';
import { NodeRefused, readDocument } from './node-source';

/**
 * The boundary editor's half of the node's console surface (ADR-010 §2,
 * SUP-1400).
 *
 * Two reads and two writes, all on the node's loopback address, all carrying the
 * person's own access token. The reads follow the rule every other read on this
 * surface follows (`readDocument`): a document that did not arrive is **absent**,
 * and a 401 or 403 is `NodeRefused` and thrown, because that is a fact about the
 * person and has a screen of its own in front of the door.
 *
 * The writes cannot follow it, and that is the whole reason this file exists. A
 * preview that failed and a preview the node refused are different answers: a
 * 409 is a screen drawn against a boundary that has since moved, a 422 names the
 * field, a 404 says this deployment applies nothing at all. A write that came
 * back as `null` would collapse all three into "the node did not answer" — on the
 * one surface where the answer is what the officer acts on.
 */

/** What the node answered, when the answer was not the document. */
export interface WriteRefused {
  /** The node's own `status`, as the appendix fixes it. */
  status:
    | 'stale-boundary'
    | 'uncheckable'
    | 'forbidden'
    | 'no-identity-provider'
    | 'not-editable'
    | 'no-policy'
    | 'unavailable';
  /** The hash in force, on a 409 — what the screen has to re-read against. */
  currentHash?: string;
  /** Which field a 422 is about. */
  field?: string;
  /** The role a 403 says the path needs, as the node named it. */
  requiredRole?: string;
  /** The node's own sentence, rendered verbatim where this surface renders one. */
  reason?: string;
  /** The status code the relay answers the browser with. */
  http: number;
}

export type Written<T> = { document: T } | { refused: WriteRefused };

/**
 * How long a console write may take.
 *
 * Not `config.requestTimeoutMs`, which is 2 s because it bounds a board poll that
 * runs every second: an apply compiles a Cedar set, validates it in cedar-wasm's
 * strict mode, signs the manifest, writes the sealed generation and emits the
 * receipt before it answers (ADR-010 §2.2), and a client that gave up on that at
 * two seconds would leave an officer looking at a refusal for a change that was
 * being applied. The node holds one apply at a time, so the ceiling is a queue of
 * one plus the work.
 */
const WRITE_TIMEOUT_MS = 30_000;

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

/** `GET /internal/console/ledger` — every applied change, with its signature. */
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
  );
}

/**
 * One write, with the node's own refusal kept whole.
 *
 * The body is relayed verbatim and parsed by the **node**, which is the only
 * parser that matters: this container holds the token and forwards it, and a
 * second validation here would be a second opinion about a contract the
 * enforcement point owns — and would answer 400 to a body the node would have
 * answered 422 to, with a different field in it.
 *
 * A 401 or a 403 is not folded into a refusal: it is `NodeRefused`, thrown, the
 * same way every read on this surface throws it, so the route answers the door
 * rather than drawing a panel about a token the node will not accept.
 */
async function write<T>(
  url: URL,
  body: unknown,
  accessToken: string,
  parse: (value: unknown) => T,
  fetcher: typeof fetch,
): Promise<Written<T>> {
  let response: Response;
  try {
    response = await fetcher(url, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(WRITE_TIMEOUT_MS),
      cache: 'no-store',
    });
  } catch {
    /* The node did not answer at all, which on a write is the one case the
       screen may not read as "nothing happened": an apply whose answer was lost
       may have landed. The console re-reads the boundary on this refusal, and
       the node answers a retried apply with the generation it already applied
       (ADR-010 §6, replay). */
    return { refused: { status: 'unavailable', http: 503 } };
  }

  if (response.ok) return { document: parse(await response.json()) };

  const answered = (await bodyOf(response)) ?? {};
  /* A 403 that names the role the path needs is about the **role** and not about
     the token: the node accepted this person and will not let them do this. It is
     relayed as itself, with the role in it, rather than as the door — the screen
     for a role that may not apply a boundary is the page without the control on
     it, which it is already showing (§1.4). Everything else at 401 or 403 is the
     token, and that is the door. */
  if (response.status === 401 || (response.status === 403 && answered.requiredRole === undefined)) {
    throw new NodeRefused(response.status, typeof answered.reason === 'string' ? answered.reason : undefined);
  }

  return {
    refused: {
      status: statusOf(answered.status, response.status),
      ...(typeof answered.currentHash === 'string' ? { currentHash: answered.currentHash } : {}),
      ...(typeof answered.field === 'string' ? { field: answered.field } : {}),
      ...(typeof answered.requiredRole === 'string' ? { requiredRole: answered.requiredRole } : {}),
      ...reasonOf(answered),
      http: response.status,
    },
  };
}

/**
 * Which refusal this is, by the node's own `status` where it sent one.
 *
 * The status code is the fallback and not the answer: 404 is two different
 * deployments (`no-identity-provider` and `not-editable`) and the console draws
 * the same read-only screen for both, but it is the node that knows which.
 */
function statusOf(status: unknown, http: number): WriteRefused['status'] {
  const named = [
    'stale-boundary',
    'uncheckable',
    'forbidden',
    'no-identity-provider',
    'not-editable',
    'no-policy',
  ] as const satisfies readonly WriteRefused['status'][];
  if (typeof status === 'string' && (named as readonly string[]).includes(status)) {
    return status as WriteRefused['status'];
  }
  if (http === 403) return 'forbidden';
  if (http === 409) return 'stale-boundary';
  if (http === 422 || http === 400) return 'uncheckable';
  if (http === 404) return 'not-editable';
  return 'unavailable';
}

/**
 * The node's own sentence about this refusal.
 *
 * `reason` is what the console surface answers with (`asHttp` in
 * `console.controller.ts`); a body the node's own body parser refused answers in
 * Nest's shape instead, with one line per field that is wrong — which is the
 * message an officer needs just as much, so it is read rather than dropped.
 */
function reasonOf(answered: Record<string, unknown>): { reason?: string } {
  if (typeof answered.reason === 'string') return { reason: answered.reason };
  if (typeof answered.message === 'string') return { reason: answered.message };
  if (Array.isArray(answered.message)) return { reason: answered.message.map(String).join('; ') };
  return {};
}

/** The node's answer as an object, or nothing where it was not one. */
async function bodyOf(response: Response): Promise<Record<string, unknown> | undefined> {
  try {
    const value: unknown = await response.json();
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}
