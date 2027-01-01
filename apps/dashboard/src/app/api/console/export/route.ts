import { readArchive } from '@/server/console-archive';
import { authorized, refusalAnswer } from '@/server/console-route';
import { refusedAnswer } from '@/server/console-write';

/**
 * The archive of everything this organization has applied (ADR-010 §3.7,
 * SUP-1429).
 *
 * A `GET` behind a real anchor, whose click the screen takes over where its
 * script ran (SUP-1447): what the person wants is a file on their disk, and what
 * they also need is the reason where no file comes. So the browser following this
 * link is still the whole flow on a page that never hydrated, and a hydrated page
 * fetches the same route and reads the refusal below back out of it. The two
 * downloads the organization screen offers are this one route twice —
 * `?includePrivate=true` is the only difference, and it is the node's to refuse,
 * not this container's to gate.
 *
 * **The bytes are relayed, not re-serialised.** Every document in the archive is
 * its own evidence and its signatures are checked over canonical text on the far
 * side, so this route is a pipe between the node that signed them and the node
 * that will verify them. A Zod round-trip here would put this build's schema
 * between the two.
 *
 * It does not check the role or the freshness of the authentication. Both are the
 * node's — `@RequiresRole('officer')` on the route and `StateArchiveService`'s own
 * check on the private half — and a copy of either here would be a second
 * enforcement point that can drift from the first. What the screen does is draw
 * the private download only where the node would serve it, which is a convenience
 * and never the control (§1.2).
 */
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(request: Request): Promise<Response> {
  const session = await authorized();
  if ('answer' in session) return session.answer;

  const includePrivate = new URL(request.url).searchParams.get('includePrivate') === 'true';

  try {
    const read = await readArchive(session.config, session.accessToken, includePrivate);
    if ('refused' in read) return refusedAnswer(read.refused);
    return new Response(read.response.body, {
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        /* So a browser offers to save it rather than rendering a megabyte of
           base64 in a tab. The node serves the document and says nothing about
           what it is for; which of the two archives this is belongs in the name,
           because the one difference between the files is invisible in a
           Downloads folder and one of them is a file of bearer credentials. */
        'content-disposition': `attachment; filename="${filenameOf(includePrivate)}"`,
      },
    });
  } catch (cause) {
    const refusal = refusalAnswer(cause);
    if (refusal !== undefined) return refusal;
    throw cause;
  }
}

/** What the saved file is called, dated so two downloads do not collide. */
function filenameOf(includePrivate: boolean): string {
  const day = new Date().toISOString().slice(0, 'YYYY-MM-DD'.length);
  return includePrivate ? `cohort-agent-archive-${day}-with-private-store.json` : `cohort-agent-archive-${day}.json`;
}
