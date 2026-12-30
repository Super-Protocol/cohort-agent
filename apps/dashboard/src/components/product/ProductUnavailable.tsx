import { product } from '@/copy/product';

/**
 * The two states that are not a session: nothing yet, and nothing at all.
 *
 * Both say what they are and neither fills anything in. "Node unreachable" is a
 * state the screen leaves as soon as the node answers — the subscription keeps
 * retrying — and until it does, the screen shows the absence rather than the last
 * thing it saw. A recording of a screen that kept drawing a node that had gone
 * away would be a recording of a mock-up.
 */
export function ProductUnavailable({ reason }: { reason: 'loading' | 'unreachable' }) {
  const title = reason === 'loading' ? product.state.loading : product.state.unreachable;
  const note = reason === 'loading' ? product.state.loadingNote : product.state.unreachableNote;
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
