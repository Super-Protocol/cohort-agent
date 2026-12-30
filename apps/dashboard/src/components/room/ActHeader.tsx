import { product } from '@/copy/product';
import { cn } from '@/lib/cn';
import type { ActId } from '@/lib/room';

const ORDER: ActId[] = ['opening', 'question', 'laboratories', 'exchange', 'answer', 'proof'];

/**
 * The one line that answers "what am I looking at".
 *
 * It is written to be *said*, not only read: SUP-1311 narrates the video from
 * these sentences, so the header on screen and the voice-over are the same
 * sentence rather than two descriptions of one picture (Denis, 2026-12-29). That
 * is why the lead is a full sentence with a subject and a verb and not a label.
 */
export function ActHeader({ act, className }: { act: ActId; className?: string }) {
  const index = ORDER.indexOf(act);
  const line = product.act[act];
  return (
    <div
      className={cn(
        '@max-stage/room:h-10 @max-stage/room:px-5 flex h-12 shrink-0 items-center gap-3.5 border-b border-border bg-surface-2 px-7',
        className,
      )}
    >
      <h1 className="text-[1.0625rem] leading-6 font-semibold tracking-tight">{line.lead}</h1>
      <p className="min-w-0 truncate text-base text-muted-foreground">{line.tail}</p>
      <div className="ml-auto flex shrink-0 items-center gap-2">
        <span className="text-xs text-muted-foreground">
          {product.act.stepLabel} {index + 1} {product.act.stepOf} {ORDER.length}
        </span>
        {ORDER.map((id, position) => (
          <span
            key={id}
            aria-hidden="true"
            className={cn(
              'h-1 rounded-full transition-all',
              position < index && 'w-5.5 bg-admitted',
              position === index && 'w-8 bg-primary',
              position > index && 'w-5.5 bg-border-strong',
            )}
          />
        ))}
      </div>
    </div>
  );
}
