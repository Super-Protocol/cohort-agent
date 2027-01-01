import { NodeRefused } from './node-source';

/**
 * One write to the node's console surface, with the node's own refusal kept
 * whole (ADR-010 appendix).
 *
 * Every read on this surface follows one rule — a document that did not arrive is
 * **absent**, and the screen renders the absence. The writes cannot, and that is
 * the whole reason this module exists. A preview that failed and a preview the
 * node refused are different answers: a 409 is a screen drawn against a state that
 * has since moved, a 422 names the field, a 403 names the role the section needs,
 * a 404 says this deployment applies nothing at all. A write that came back as
 * `null` would collapse all of them into "the node did not answer" — on the one
 * surface where the answer is what the person acts on.
 *
 * Two things this module deliberately does not do: it does not parse the body on
 * the way out (the node is the only parser that matters, and a second one would
 * answer 400 where the enforcement point would have answered 422 with a field in
 * it), and it does not check the role, the freshness of the authentication, the
 * base hash or the base generation. All four are the node's, and a copy of any of
 * them here would be a second enforcement point that can drift from the first.
 *
 * It was `console-boundary.ts`'s private half until SUP-1405, when the settings
 * applies and the key rotation needed exactly the same four answers. One copy,
 * because the alternative is two relays that disagree about what a 409 is.
 */

/** What the node answered, when the answer was not the document. */
export interface WriteRefused {
  /** The node's own `status`, as the appendix fixes it. */
  status:
    | 'stale-boundary'
    | 'stale-trust'
    | 'stale-generation'
    | 'uncheckable'
    | 'forbidden'
    | 'no-identity-provider'
    | 'not-editable'
    | 'no-policy'
    /**
     * The two a session stop is refused with, and neither is about a screen
     * being stale (ADR-010 §5.1, SUP-1420).
     *
     * `bootstrap-session` is the 409 for the session this deployment falls back
     * to, which cannot end while everything unbound still files into it;
     * `unknown-session` is the 404 for an id this node holds no store for, which
     * is who a list one poll behind a restart is. Both are named rather than
     * folded into the conflict the route passes, because the screen for each is
     * the node's own sentence and not *re-read, the state moved*.
     */
    | 'bootstrap-session'
    | 'unknown-session'
    /**
     * The body was refused for its size, by whatever read it first (SUP-1446).
     *
     * The node's own `JSON_BODY_LIMIT` is 16 MB and the archive import is the
     * one write that can approach it, so this is a 413 the node answered about
     * an archive it would not parse. Its own status rather than `unavailable`
     * because the two are opposite facts: `unavailable` is an answer that may
     * have been lost over a write that may have landed, and this is a request
     * that was read far enough to be measured and then refused whole — nothing
     * was applied, and re-reading the state says nothing a person needs.
     */
    | 'too-large'
    /**
     * The node could not assemble the archive it was asked for (SUP-1449).
     *
     * A 500 of the node's own, with `field` naming the part of the assembly that
     * failed and `reason` carrying its sentence. Its own status rather than
     * `unavailable` because the node was heard from and answered: there is
     * nothing to re-read and nothing that may have landed — what there is, where
     * the private store is the part that failed, is the published archive.
     */
    | 'archive-failed'
    | 'unavailable';
  /** The hash in force, on a 409 about the boundary or the trust — for the ledger. */
  currentHash?: string;
  /**
   * The generation in force, on any 409 this surface answers.
   *
   * One counter for the whole organization: a boundary apply, a peers apply and a
   * settings apply all move it (ADR-010 §3.3), so a settings screen drawn before
   * somebody else's **boundary** change is stale too, and this is the number every
   * one of them has to re-read against. It is the boundary's compare-and-swap as
   * well since SUP-1414 — a classes-only apply moves the entity set and leaves the
   * meaning hash where it was, so the hash is not an identity of the set in force.
   */
  currentGeneration?: number;
  /** Which field a 422 is about. */
  field?: string;
  /** The role a 403 says the path needs, as the node named it. */
  requiredRole?: string;
  /**
   * Which kind of 403 this is: `role` or `stale-auth` (ADR-010 §1.2, §6).
   *
   * Two different facts and two different screens — the node accepting this
   * person and refusing the act, against the node wanting them to prove who they
   * are again before it signs. Relayed rather than guessed at, because collapsing
   * them tells somebody their sign-in expired about a sign-in that is working.
   */
  reason?: string;
  /** The status code the relay answers the browser with. */
  http: number;
}

export type Written<T> = { document: T } | { refused: WriteRefused };

/**
 * How long a console write may take.
 *
 * Not `config.requestTimeoutMs`, which is 2 s because it bounds a board poll that
 * runs every second: an apply compiles a Cedar set or signs a settings document,
 * writes the sealed generation and emits the receipt before it answers (ADR-010
 * §2.2, §5.2), and a client that gave up on that at two seconds would leave
 * somebody looking at a refusal for a change that was being applied. The node
 * holds one apply at a time, so the ceiling is a queue of one plus the work.
 */
export const WRITE_TIMEOUT_MS = 30_000;

/**
 * A refusal the node answered a write with, relayed to the browser whole.
 *
 * Status code *and* body, because the screen acts on both: a 409 carries the hash
 * or the generation in force and the console re-reads against it, a 422 carries
 * the field and the console shows it, a 403 carries the role and the reason, and
 * a 404 is a deployment that applies nothing and gets the read-only screen
 * (ADR-010 appendix, Q19). Flattening them into one error would leave the person
 * with a message and no next step on the one surface where the next step is the
 * product.
 */
export function refusedAnswer(refused: WriteRefused): Response {
  const { http, ...body } = refused;
  return Response.json(body, { status: http, headers: { 'cache-control': 'no-store' } });
}

/**
 * One write, with the node's own refusal kept whole.
 *
 * A 401 or a 403 that names no role is not folded into a refusal: it is
 * `NodeRefused`, thrown, the same way every read on this surface throws it, so
 * the route answers the door rather than drawing a panel about a token the node
 * will not accept.
 */
export async function write<T>(
  url: URL,
  body: unknown,
  accessToken: string,
  parse: (value: unknown) => T,
  fetcher: typeof fetch,
  /** Which conflict a 409 with no `status` on it is, which only the caller knows. */
  conflict: WriteRefused['status'],
  /**
   * How long this one write may take, where an apply's ceiling is not its
   * ceiling.
   *
   * The import is the one such write: it holds every key to its thumbprint,
   * checks every record's signature, walks both chains and loads every
   * generation's set through the loader a start uses — a whole claim's worth of
   * verification rather than one apply's (ADR-010 §3.7).
   */
  timeoutMs: number = WRITE_TIMEOUT_MS,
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
      signal: AbortSignal.timeout(timeoutMs),
      cache: 'no-store',
    });
  } catch {
    /* The node did not answer at all, which on a write is the one case the
       screen may not read as "nothing happened": an apply whose answer was lost
       may have landed. The console re-reads the state on this refusal, and the
       node answers a retried apply with the generation it already applied
       (ADR-010 §6, replay). */
    return { refused: { status: 'unavailable', http: 503 } };
  }

  if (response.ok) return { document: parse(await response.json()) };
  return { refused: await refusalFrom(response, conflict) };
}

/**
 * The node's refusal of a console request, read once and the same way everywhere.
 *
 * Shared with the archive export, which is a **read** and is the one read on this
 * surface that may not be folded into `null`: a 403 `stale-auth` on
 * `?includePrivate=true` is the node asking an officer to prove who they are
 * again, and a download that silently produced nothing would be the screen
 * answering a question the node had answered for it (SUP-1429).
 *
 * A 401 or a 403 that names no role is not a refusal of the request but of the
 * person: it is `NodeRefused`, thrown, so the route answers the door.
 */
export async function refusalFrom(
  response: Response,
  /** Which conflict a 409 with no `status` on it is, which only the caller knows. */
  conflict: WriteRefused['status'],
): Promise<WriteRefused> {
  const answered = (await bodyOf(response)) ?? {};
  /* A 403 that names the role the path needs is about the **role** and not about
     the token: the node accepted this person and will not let them do this. It is
     relayed as itself, with the role in it, rather than as the door — the screen
     for a role that may not apply something is the page without the control on
     it, which it is already showing (§1.4). Everything else at 401 or 403 is the
     token, and that is the door. */
  if (response.status === 401 || (response.status === 403 && answered.requiredRole === undefined)) {
    throw new NodeRefused(response.status, typeof answered.reason === 'string' ? answered.reason : undefined);
  }

  return {
    status: statusOf(answered.status, response.status, conflict),
    ...(typeof answered.currentHash === 'string' ? { currentHash: answered.currentHash } : {}),
    ...(typeof answered.currentGeneration === 'number' ? { currentGeneration: answered.currentGeneration } : {}),
    ...(typeof answered.field === 'string' ? { field: answered.field } : {}),
    ...(typeof answered.requiredRole === 'string' ? { requiredRole: answered.requiredRole } : {}),
    ...reasonOf(answered),
    http: response.status,
  };
}

/**
 * Which refusal this is, by the node's own `status` where it sent one.
 *
 * The status code is the fallback and not the answer: 404 is two different
 * deployments (`no-identity-provider` and `not-editable`) and the console draws
 * the same read-only screen for both, but it is the node that knows which. And
 * 409 is three different conflicts — a boundary hash, the trust chain's own
 * generation and the shared settings counter — which carry different numbers to
 * re-read against, so the route being written to is what names the one a bare 409
 * means.
 */
function statusOf(status: unknown, http: number, conflict: WriteRefused['status']): WriteRefused['status'] {
  const named = [
    'stale-boundary',
    'stale-trust',
    'stale-generation',
    'uncheckable',
    'forbidden',
    'no-identity-provider',
    'not-editable',
    'no-policy',
    'bootstrap-session',
    'unknown-session',
    'too-large',
    'archive-failed',
  ] as const satisfies readonly WriteRefused['status'][];
  if (typeof status === 'string' && (named as readonly string[]).includes(status)) {
    return status as WriteRefused['status'];
  }
  if (http === 403) return 'forbidden';
  /* Nest answers its own 413 when a body crosses `JSON_BODY_LIMIT`, with
     `message: 'request entity too large'` and no `status` of the node's on it —
     so the code is what names this one, and `reasonOf` carries the sentence.
     Folding it into `unavailable` would tell an officer that an import which was
     never parsed may have landed (SUP-1446). */
  if (http === 413) return 'too-large';
  if (http === 409) return conflict;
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
 * message a person needs just as much, so it is read rather than dropped.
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
