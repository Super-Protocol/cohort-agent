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
    /* A minimum height rather than a height: the band below it is what gives
       way when a sentence needs two lines, and at 1440 one of them does —
       `…and an approved versi…` was the opening act's second sentence cut by
       the `truncate` this row used to carry (CTO, 2026-12-30). These two
       sentences are the voice-over (SUP-1311); half of one is not a shorter
       voice-over, it is the wrong line. */
    <div
      className={cn(
        '@max-stage/room:min-h-10 @max-stage/room:px-5 @max-stage/room:py-1.5 flex min-h-12 shrink-0 items-center gap-x-3.5 gap-y-1 border-b border-border bg-surface-2 px-7',
        className,
      )}
    >
      <h1 className="shrink-0 text-[1.0625rem] leading-6 font-semibold tracking-tight">{line.lead}</h1>
      <p className="min-w-0 text-base leading-6 text-muted-foreground">{line.tail}</p>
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
