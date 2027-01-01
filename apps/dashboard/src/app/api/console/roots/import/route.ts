import { importRoot } from '@/server/console-peers';
import { authorized, refusalAnswer } from '@/server/console-route';
import { refusedAnswer } from '@/server/console-write';

/**
 * A cloud root an officer pinned out of band (ADR-010 §4.4).
 *
 * The one step of approving a peer that no console can take: pinning a root means
 * verifying the TEE quote embedded in its certificate against a live control
 * plane, and that verifier is BUSL-1.1 code confined to `apps/verify`. So the
 * officer runs `cohort-agent policy pin-root` on their own machine and what
 * crosses here is the file it wrote, forwarded verbatim with the generation the
 * screen was drawn against.
 *
 * This route reads no field of the document. The node checks its shape, that the
 * recorded fingerprint is the fingerprint of the certificate in it and that the
 * pin-time verdict passed on a trusted network; it cannot re-verify the quote,
 * and the `root.imported` receipt says `quote.verified_by: cli` rather than
 * implying anything else. A dashboard that validated the file first would be a
 * second opinion in front of the one that matters.
 */
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: Request): Promise<Response> {
  const session = await authorized();
  if ('answer' in session) return session.answer;

  try {
    const written = await importRoot(session.config, session.accessToken, await request.json());
    if ('refused' in written) return refusedAnswer(written.refused);
    return Response.json(written.document, { headers: { 'cache-control': 'no-store' } });
  } catch (cause) {
    const refusal = refusalAnswer(cause);
    if (refusal !== undefined) return refusal;
    throw cause;
  }
}
