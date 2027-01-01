import { product } from '@/copy/product';
import type { Unavailable } from '@/lib/product/stream';

/** What the screen has instead of a state: the stream's reasons, plus the first read. */
export type UnavailableReason = Unavailable | 'loading';

/**
 * The two states that are not a session: nothing yet, and nothing at all.
 *
 * Six now, and four of them are the door: a session that ended under an open
 * screen, an account with no role, a token the node refused, and a provider whose
 * own deployment is not the approved version (ADR-010 §1.5, §1.2, §6). Each is
 * drawn for the moment it takes the browser to reach the sign-in page, because
 * "node unreachable" about a node that is answering would be the screen blaming
 * the wrong thing — which is exactly what the first version of this did to an
 * account holding only `default-roles-<realm>`.
 *
 * Both of the others say what they are and neither fills anything in. "Node unreachable" is a
 * state the screen leaves as soon as the node answers — the subscription keeps
 * retrying — and until it does, the screen shows the absence rather than the last
 * thing it saw. A recording of a screen that kept drawing a node that had gone
 * away would be a recording of a mock-up.
 */
export function ProductUnavailable({ reason }: { reason: UnavailableReason }) {
  const copy = {
    loading: [product.state.loading, product.state.loadingNote],
    unreachable: [product.state.unreachable, product.state.unreachableNote],
    'signed-out': [product.state.signedOut, product.state.signedOutNote],
    'no-role': [product.state.noRole, product.state.noRoleNote],
    rejected: [product.state.rejected, product.state.rejectedNote],
    'provider-unattested': [product.state.providerUnattested, product.state.providerUnattestedNote],
  } as const;
  const [title, note] = copy[reason];
  return (
    <div className="canvas-plane flex h-full min-h-dvh items-center justify-center p-10">
      <section
        aria-live="polite"
        className="max-w-128 rounded-xl border border-dashed border-border-strong bg-surface-2 p-8 text-center"
      >
        <p className="text-[1.75rem] leading-tight font-semibold tracking-tight">{title}</p>
        <p className="mt-3 text-base text-muted-foreground">{note}</p>
      </section>
    </div>
  );
}
