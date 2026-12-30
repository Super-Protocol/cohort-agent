import { cn } from '@/lib/cn';

/**
 * Something this deployment does not do, said where the action would have been
 * (SUP-1344).
 *
 * Three of the product's actions happen somewhere else by design — a boundary
 * change is a newly signed policy set, the signed set and the receipt bundle are
 * served by the node, and `verify` runs on a machine that was not part of the
 * session. Each used to be a `disabled` button carrying its reason in a native
 * `title`, which is a reason that does not exist on a touch device, in a
 * screenshot or in the video: on the frame they read as ordinary buttons a
 * person could press.
 *
 * So the screens draw no button for them and draw this instead. The dashed
 * border is the same mark the product already uses for "nothing here, and here
 * is why" — the empty rail, the empty receipts view, the boundary a node has not
 * served — because that is exactly what this is.
 */
export function ElsewhereNote({ title, note, className }: { title: string; note: string; className?: string }) {
  return (
    <div className={cn('rounded-xl border border-dashed border-border-strong bg-surface-2 p-4', className)}>
      <p className="text-eyebrow font-semibold uppercase text-faint-foreground">{title}</p>
      <p className="mt-2 text-sm text-muted-foreground">{note}</p>
    </div>
  );
}
