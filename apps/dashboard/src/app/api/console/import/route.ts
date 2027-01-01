import { importArchive } from '@/server/console-archive';
import { authorized, refusalAnswer } from '@/server/console-route';
import { refusedAnswer } from '@/server/console-write';

/**
 * An archive, back in force as a new generation here (ADR-010 §3.7, SUP-1429).
 *
 * The widest officer write on this surface and the one with the narrowest anchor:
 * generation 0 of the archive has to verify against the officer key of the pack
 * **this** node runs with, so the widest thing an officer can do with it is
 * restore what their own officer signature already covers. An archive another
 * officer signed is a 422 with `field: officer`, relayed whole — changing
 * officers is a re-signed pack (§3.4) and a different act from an import.
 *
 * 200 and not 202: by the time this answers, both generations are on the state
 * volume, the receipt is in the published ledger, the engine evaluates the
 * imported set and the gate reads the imported peers. This route adds nothing to
 * that — it forwards the document and the session's access token and relays the
 * answer, which is the point: the token is what the node records a hash of in the
 * receipt, and a console that minted its own authority here would be the one place
 * in the chain of custody with nobody in it.
 */
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: Request): Promise<Response> {
  const session = await authorized();
  if ('answer' in session) return session.answer;

  try {
    /* The archive is not parsed here. The node is the only parser that matters —
       it has to read officer-supplied bytes inside the enclave whatever this
       container did with them first — and a second schema here would answer 400
       where the enforcement point answers 422 with the field an officer can act
       on. What a malformed body gets is the node's own refusal. */
    const written = await importArchive(session.config, session.accessToken, await request.json());
    if ('refused' in written) return refusedAnswer(written.refused);
    return Response.json(written.document, { headers: { 'cache-control': 'no-store' } });
  } catch (cause) {
    const refusal = refusalAnswer(cause);
    if (refusal !== undefined) return refusal;
    /* A body this container could not read as JSON at all. The screen refuses a
       file it cannot parse before it ever gets here, so this is the belt to that
       brace — and it is 400 rather than 500 because nothing about it is the
       node's or this server's fault. */
    if (cause instanceof SyntaxError) {
      return Response.json({ status: 'uncheckable', reason: cause.message }, { status: 400 });
    }
    throw cause;
  }
}
