import {
  type NodeSessionState,
  nodeSessionSchema,
  type PublicNodeStatus,
  publicNodeStatusSchema,
} from '@cohort-agent/schemas';

import { type BoardSources, composeBoard } from '@/lib/board/compose';
import type { BoardRead } from '@/lib/board/stream';
import type { DashboardConfig } from './config';

/**
 * One read of the board, from the nodes themselves.
 *
 * The same type the stream carries and the screen renders, declared once in
 * `@/lib/board/stream`: `null` from a read below is "unreachable" above, and two
 * spellings of that would be two answers to one question.
 */
export type { BoardRead };

/**
 * Reads this node's session and the other organizations' public status pages.
 *
 * Every document is parsed against the published schema before it is used, the
 * peers' as strictly as the node's own: a peer's status page is a document from
 * another organization, and nothing on this screen may depend on it being
 * well-formed. A peer that cannot be read is left out, and its card with it —
 * the board shows the organizations it could actually read.
 */
export async function readBoard(
  config: DashboardConfig,
  fetcher: typeof fetch = fetch,
  accessToken?: string,
): Promise<BoardRead> {
  const own = await readDocument(
    new URL('/internal/session', config.nodeUrl),
    nodeSessionSchema.parse.bind(nodeSessionSchema),
    config,
    fetcher,
    accessToken,
  );
  if (own === null) return { unavailable: 'unreachable' };

  // The other half of this organization's own verdicts: what its gate verified
  // about the callers that reached it. The node cannot have them, because a
  // blocked caller never reaches the node.
  const ownGate = await readDocument(
    new URL('/public/status', config.gateUrl),
    publicNodeStatusSchema.parse.bind(publicNodeStatusSchema),
    config,
    fetcher,
  );
  const inbound = (ownGate?.peerVerdicts ?? []).filter((verdict) => verdict.direction === 'inbound');
  const withInbound: NodeSessionState = { ...own, peerVerdicts: [...own.peerVerdicts, ...inbound] };

  const peers: PublicNodeStatus[] = [];
  for (const url of config.peerStatusUrls) {
    const peer = await readDocument(
      new URL(url),
      publicNodeStatusSchema.parse.bind(publicNodeStatusSchema),
      config,
      fetcher,
    );
    if (peer !== null) peers.push(peer);
  }

  const sources: BoardSources = { own: withInbound, peers, order: config.order };
  return { board: composeBoard(sources) };
}

/**
 * The node refused this request, which is a different fact from not answering.
 *
 * Thrown rather than folded into `null` because it is not about the document: a
 * 401 is a token the node will not accept and a 403 `no-role` is an account the
 * organization's identity provider has granted nothing. Both are about the
 * **person**, both have a screen of their own in front of the door (SUP-1389),
 * and both used to reach the reader as "node unreachable" — about a node that was
 * answering perfectly well (CTO review of PR #97).
 *
 * It propagates out of `readBoard` and `readProduct` on purpose. One refused read
 * of **this node's own** documents means every such read on that tick is refused,
 * so there is nothing to compose and nothing to render: the answer is the door,
 * decided once, rather than six documents each rendering their own absence. A
 * public read refuses on its own authority and is dropped on its own — see
 * {@link readDocument}.
 */
export class NodeRefused extends Error {
  /** Which screen in front of the door this is. */
  readonly refusal: 'no-role' | 'rejected' | 'provider-unattested';

  constructor(status: number, reason: string | undefined) {
    super(`the node refused this session's token: ${status} ${reason ?? ''}`.trim());
    this.name = 'NodeRefused';
    // A 403 the node answered with `no-role` is the one case a person can act on
    // themselves — an officer grants them a role in the provider — so it is the
    // only one that gets its own screen. `provider-unattested` is the other
    // actionable one and is about nobody's token at all: the provider's own
    // deployment is not the version this organization approved, which an officer
    // either approves or takes down (SUP-1422). Every other refusal is the
    // deployment's issuer settings and the provider disagreeing, which is
    // `rejected`.
    this.refusal =
      status === 403 && reason === 'no-role'
        ? 'no-role'
        : reason === 'provider-unattested'
          ? 'provider-unattested'
          : 'rejected';
  }
}

/**
 * Is this the node's refusal?
 *
 * By shape and not by `instanceof`, which is the whole reason this function
 * exists. Next bundles a server module per entry point, so the `NodeRefused` a
 * route handler holds and the one `product-source` threw can be two classes with
 * one name — and `instanceof` then answers `false`, the refusal falls through to
 * the stream's own catch, and the reader is told the node is unreachable. Which
 * is exactly the bug this was written to fix, reintroduced one layer down; the
 * e2e case with `roles: []` is what caught it.
 */
export function isNodeRefused(cause: unknown): cause is NodeRefused {
  return (
    typeof cause === 'object' &&
    cause !== null &&
    (cause as { name?: unknown }).name === 'NodeRefused' &&
    typeof (cause as { refusal?: unknown }).refusal === 'string'
  );
}

/**
 * One document, parsed, or `null`.
 *
 * Shared with the product surface's reads (`product-source.ts`): the rule that a
 * document which did not arrive, or arrived malformed, is read as **absent** is
 * the whole of the dashboard's error handling, and one spelling of it is what
 * keeps the two surfaces from disagreeing about what "the node did not answer"
 * means.
 *
 * A 401 or a 403 **on a read that carried a token** is not absent: it is
 * {@link NodeRefused}, thrown, because it is a fact about the person rather than
 * about the document. On a read that carried none it is absent like anything else
 * — a public status page is another organization's, and its refusal says nothing
 * about who is signed in here. Everything else the node answers with — a 503
 * before it has a session, a timeout, a body that does not parse — is absent too,
 * and the screen renders the absence of that one thing.
 */
export async function readDocument<T>(
  url: URL,
  parse: (value: unknown) => T,
  config: DashboardConfig,
  fetcher: typeof fetch,
  accessToken?: string,
): Promise<T | null> {
  try {
    const response = await fetcher(url, {
      headers: {
        accept: 'application/json',
        /* The person's own authority, forwarded to the enforcement point
           (ADR-010 §1.1). It travels on every read, including the ones a node
           with no identity provider ignores: the dashboard does not decide which
           routes need it, and a header the node has no use for is dropped by the
           node rather than guessed at here. */
        ...(accessToken === undefined ? {} : { authorization: `Bearer ${accessToken}` }),
      },
      signal: AbortSignal.timeout(config.requestTimeoutMs),
      cache: 'no-store',
    });
    /* Only a read that **carried** a token can be a refusal of this session.
     *
     * The reads on this surface are two kinds and they were briefly treated as
     * one: this node's own documents, which travel with the person's access
     * token, and the public ones, which carry nothing — the own gate's
     * `/public/status`, every peer organization's status page, and the sign-in
     * page's read of the organization name, which happens before anybody is
     * signed in. A 403 from one of those is **another organization's ingress**
     * saying no, and the rule for it has always been the right one: that peer is
     * dropped and its card with it. Throwing on it instead sent a signed-in
     * viewer to the sign-in page about a token this node had accepted, and on the
     * five-organization stand one peer refusing would have taken everybody else
     * to the door with it (CTO review of the delta on PR #97).
     */
    if (accessToken !== undefined && (response.status === 401 || response.status === 403)) {
      const reason = await reasonOf(response);
      /* A 403 the node gave because of the **role** is not the door: it accepted
       * this token and will not let this person read this one document. One read
       * on this surface is above a role — `GET /internal/console/data-sources` is
       * an operator's (ADR-010 appendix) — and a viewer meeting it is a viewer
       * whose sign-in is working, so the document is **absent** and the screen
       * renders the absence, which is the rule every other failed read follows.
       * `no-role` is the other 403 and stays the door: that account holds no role
       * at all, and an officer grants one in the identity provider (SUP-1405).
       */
      if (!(response.status === 403 && reason === 'role')) throw new NodeRefused(response.status, reason);
      return null;
    }
    /* The one 503 that is an answer about the **provider** and not about the node
       having no session yet: `identity-provider-unattested` is the node refusing
       to read a key from a Keycloak whose own deployment is not the version this
       organization approved (ADR-010 §6). No token of anybody's will be accepted
       until that is resolved, so it is a screen in front of the door and not an
       empty panel — the same reasoning `no-role` is thrown under. */
    if (accessToken !== undefined && response.status === 503) {
      if ((await statusOf(response)) === 'identity-provider-unattested') {
        throw new NodeRefused(response.status, 'provider-unattested');
      }
      return null;
    }
    // Every other 503 is the node saying it has no session yet, which is not an
    // error and not a state to retry out of: there is nothing to render until it
    // has one.
    if (!response.ok) return null;
    return parse(await response.json());
  } catch (cause) {
    if (isNodeRefused(cause)) throw cause;
    return null;
  }
}

/**
 * The node's own `reason`, out of a refusal body.
 *
 * Read rather than inferred from the status, because the two 403s the node
 * answers with mean different things to the person in front of the screen: one
 * needs an officer in the identity provider and the other needs nothing from
 * anybody. An unreadable body is no reason at all, which lands on `rejected` —
 * the honest default, since a refusal nobody can parse is not one anybody should
 * be told to act on.
 */
async function reasonOf(response: Response): Promise<string | undefined> {
  try {
    const body = (await response.json()) as { reason?: unknown };
    return typeof body.reason === 'string' ? body.reason : undefined;
  } catch {
    return undefined;
  }
}

/** The node's own `status`, out of a body that carries one instead of a `reason`. */
async function statusOf(response: Response): Promise<string | undefined> {
  try {
    const body = (await response.json()) as { status?: unknown };
    return typeof body.status === 'string' ? body.status : undefined;
  } catch {
    return undefined;
  }
}

export type { NodeSessionState, PublicNodeStatus };
