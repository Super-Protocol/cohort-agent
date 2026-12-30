import { product } from '@/copy/product';
import { cn } from '@/lib/cn';

/**
 * The rule as the engine sees it.
 *
 * A policy set is several `.cedar` files and a reviewer reads each under its own
 * name (CTO, 2026-12-29), so the pane is one scroll region with a file heading
 * before each text. The text is the officer's own, comments included, exactly as
 * the node loaded it — the sentence beside it is read out of the same set, and
 * the two can be lined up character for character.
 */
export function PolicySource({
  files,
  className,
}: {
  files: readonly { file: string; text: string }[];
  className?: string;
}) {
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
        /* `grid-cols-1`: an implicit column takes the max-content of a
           `whitespace-pre-wrap` block, which is its longest line unwrapped, and
           the pane then scrolled sideways under its own scrollbar (SUP-1337). */
        className="scroll-pane scroll-shade [--shade-surface:var(--surface-2)] grid min-h-0 grid-cols-1 content-start gap-4 overflow-auto rounded-xl border border-border bg-surface-2 p-4"
      >
        {files.map((file) => (
          <div key={file.file} className="grid gap-1.5">
            {/* Named, because a signature covers a set of files and a reviewer
                checks each one of them under the name it was signed under. */}
            <p className="font-mono text-xs font-semibold text-faint-foreground">{file.file}</p>
            {/* Wrapped, not scrolled sideways: a line that runs past the right
                edge reads as a cropped frame on camera. Wrapping is the pane's
                and not the text's — the characters are the officer's, in the
                order the signature covers, and nothing here re-formats them.
                `wrap-anywhere` rather than `break-words`: a Cedar line is one
                long dotted expression with no break opportunity in it, and
                only this one counts towards the pane's own minimum width —
                `break-words` left the pane ten pixels of sideways scroll under
                a classic scrollbar (SUP-1337). */}
            <pre className="font-mono text-xs leading-5 whitespace-pre-wrap wrap-anywhere text-muted-foreground">
              {file.text}
            </pre>
          </div>
        ))}
      </div>
    </section>
  );
}
