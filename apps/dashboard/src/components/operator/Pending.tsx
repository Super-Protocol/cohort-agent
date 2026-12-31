import { cn } from '@/lib/cn';

/**
 * The console while the node is answering.
 *
 * Two rules, and each is a way the usual spinner gets it wrong.
 *
 * **It says what it is waiting for** — *Reading the boundary this node is
 * running*. A spinner on its own is a screen that could equally be broken, and
 * the whole claim of this product is that every value on it came from somewhere;
 * a pane that cannot name what it asked for is the first screen to break that.
 *
 * **The bars do not fill.** Nothing here knows how long the node will take, and
 * a progress bar that is not progress is a small lie told every time the screen
 * is opened. They breathe at `--motion-breath`, the rate the agent thinks at, and
 * a reader who asked for reduced motion gets none of it. What they do carry is
 * the *shape* of what is coming, so the page does not jump when it arrives.
 */
export function Pending({ label, lines = 3, className }: { label: string; lines?: number; className?: string }) {
  return (
    <section className={cn('rounded-xl border border-border bg-surface-1 p-6', className)} aria-busy="true">
      <p className="text-sm font-medium text-muted-foreground">{label}</p>
      <div className="mt-4 grid gap-3" aria-hidden="true">
        {widths(lines).map((width) => (
          <span
            key={width}
            className="animate-breathe block h-3 rounded-full bg-surface-3"
            style={{ width: `${width}%` }}
          />
        ))}
      </div>
    </section>
  );
}

/** The bars narrow down the pane the way a paragraph of values does. */
function widths(lines: number): number[] {
  return Array.from({ length: lines }, (_, index) => 100 - index * 14);
}
