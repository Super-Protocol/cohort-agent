import { product } from '@/copy/product';
import { cn } from '@/lib/cn';

/**
 * The signed Cedar set, exactly as it was loaded.
 *
 * It is rendered as text and never re-formatted: the meaning hash covers these
 * characters, and a pretty-printer that changed one of them would show a policy
 * that is not the policy any peer agreed to. Highlighting is done by the reader
 * of this component, not by re-parsing — see the story.
 */
export function PolicySource({ source, className }: { source: string; className?: string }) {
  return (
    <section className={cn('grid min-h-0 gap-3', className)}>
      <div>
        <h2 className="text-eyebrow font-semibold uppercase text-faint-foreground">{product.console.sourceTitle}</h2>
        <p className="mt-1.5 text-sm text-muted-foreground">{product.console.sourceNote}</p>
      </div>
      {/* biome-ignore lint/a11y/useSemanticElements: the semantic form of role=group is a form grouping element, which is not what this is */}
      <div
        role="group"
        aria-label={product.console.sourceTitle}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a scroll container reachable only by mouse fails axe scrollable-region-focusable
        tabIndex={0}
        className="min-h-0 overflow-auto rounded-xl border border-border bg-surface-2 p-4"
      >
        <pre className="font-mono text-xs leading-5 text-muted-foreground">{source}</pre>
      </div>
    </section>
  );
}
