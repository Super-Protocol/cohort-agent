import { cn } from '@/lib/cn';

/**
 * The console while the node is answering.
 *
 * Two rules it keeps. **It says what it is waiting for** — "Reading the boundary
 * this node is running" — because a spinner alone is a screen that could equally
 * be broken, and this product's whole claim is that every value on it came from
 * somewhere. And **it reserves the shape of what is coming**, so the page does
 * not jump when the answer arrives.
 *
 * The bars do not animate towards completion: nothing here knows how long the
 * node will take, and a progress bar that is not progress is a small lie told
 * every time the screen is opened. They breathe, with the product's own
 * `--motion-breath`.
 */
/** The bars, narrowing down the pane the way a paragraph of values does. */
function widths(lines: number): number[] {
  return Array.from({ length: lines }, (_, index) => 100 - index * 14);
}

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
