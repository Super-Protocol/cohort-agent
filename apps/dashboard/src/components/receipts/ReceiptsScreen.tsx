import { Identifier } from '@/components/primitives/Identifier';
import { OutcomeBadge } from '@/components/primitives/OutcomeBadge';
import { FourChecks } from '@/components/room/FourChecks';
import { product } from '@/copy/product';
import { cn } from '@/lib/cn';
import type { ReceiptGroup, ReceiptSpan, VerifyCheck } from '@/lib/room';
import type { Outcome } from '@/lib/session';
import { CheckList } from './CheckList';
import { type Verdict, VerifyVerdict } from './VerifyVerdict';

/**
 * What an outsider can prove after the session is over.
 *
 * Three columns, left to right: the verdict's ten checks in plain words, every
 * receipt grouped by the act it belongs to, and one receipt's attributes exactly
 * as it carries them. The last column is the only place on the whole product
 * where a raw attribute is the content rather than a detail — that is what this
 * screen is for.
 *
 * The screen also states what `verify` does **not** check. A proof surface that
 * only listed its successes would be the one surface in the product where the
 * reader could not tell how far the proof reaches.
 */
export function ReceiptsScreen({
  verdict,
  anchor,
  anchorNote,
  checks,
  groups,
  selectedId,
  pinnedNote,
  className,
}: {
  verdict: Verdict;
  anchor: string;
  /** What this bundle is: receipts, nodes, when. Shown next to the title. */
  anchorNote: string;
  /** When the anchor was pinned, which is the fact that makes it an anchor. */
  pinnedNote: string;
  checks: readonly VerifyCheck[];
  groups: readonly ReceiptGroup[];
  /** Which receipt is open in the third column. */
  selectedId: string;
  className?: string;
}) {
  const selected = groups.flatMap((group) => group.spans).find((span) => span.id === selectedId);

  return (
    <div className={cn('flex h-full min-h-0 flex-col bg-background', className)}>
      <header className="flex h-18 shrink-0 items-center gap-6 border-b border-border bg-surface-1 px-7">
        <span className="text-base font-semibold">{product.app.name}</span>
        <span className="min-w-0 border-l border-border pl-6">
          <span className="block truncate text-base font-semibold">{product.receipts.title}</span>
          <span className="block truncate text-xs text-muted-foreground">{anchorNote}</span>
        </span>
        <div className="ml-auto flex items-center gap-3">
          <button
            type="button"
            className="flex h-9 items-center rounded-[0.5625rem] border border-border-strong bg-surface-1 px-3.5 text-sm font-semibold"
          >
            {product.receipts.verdict.download}
          </button>
          <button
            type="button"
            className="flex h-9 items-center rounded-[0.5625rem] border border-primary bg-primary px-3.5 text-sm font-semibold text-primary-foreground"
          >
            {product.receipts.verdict.rerun}
          </button>
        </div>
      </header>

      <div className="grid min-h-0 flex-1 grid-rows-[auto_minmax(0,1fr)] gap-5 p-7">
        <VerifyVerdict verdict={verdict} anchor={anchor} anchorNote={pinnedNote} />
        <div className="grid min-h-0 grid-cols-[minmax(0,34fr)_minmax(0,40fr)_minmax(0,28fr)] gap-5">
          <Column label={product.receipts.checksTitle}>
            <CheckList checks={checks} className="min-h-0" />
            <div className="mt-auto rounded-xl border border-border bg-surface-1 p-4">
              <p className="text-eyebrow font-semibold uppercase text-faint-foreground">
                {product.receipts.notCheckedTitle}
              </p>
              <p className="mt-2 text-sm text-muted-foreground">{product.receipts.notCheckedNote}</p>
            </div>
          </Column>

          <Column scrolls label={product.receipts.spansTitle}>
            <h2 className="text-eyebrow font-semibold uppercase text-faint-foreground">
              {product.receipts.spansTitle}
            </h2>
            {groups.map((group) => (
              <section key={group.title} className="grid gap-1.5">
                <h3 className="text-eyebrow font-semibold uppercase text-muted-foreground">{group.title}</h3>
                {group.spans.map((span) => (
                  <SpanRow key={span.id} span={span} selected={span.id === selectedId} />
                ))}
              </section>
            ))}
          </Column>

          <Column scrolls label={product.receipts.selected}>
            <SpanDetail span={selected} />
          </Column>
        </div>
      </div>
    </div>
  );
}

function Column({ children, scrolls, label }: { children: React.ReactNode; scrolls?: boolean; label: string }) {
  return (
    <section
      aria-label={label}
      tabIndex={scrolls ? 0 : undefined}
      className={cn(
        'flex min-h-0 flex-col gap-3.5 rounded-xl border border-border bg-surface-1 px-5 py-4',
        scrolls && 'overflow-y-auto',
      )}
    >
      {children}
    </section>
  );
}

function SpanRow({ span, selected }: { span: ReceiptSpan; selected: boolean }) {
  return (
    <div
      aria-current={selected ? 'true' : undefined}
      className={cn(
        'flex items-center gap-2.5 rounded-[0.5625rem] border px-3 py-2.5',
        selected ? 'border-primary-border bg-primary-surface' : 'border-border bg-surface-1',
      )}
    >
      <span className="shrink-0 font-mono text-sm font-semibold">{span.name}</span>
      <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">{span.detail}</span>
      <span className="shrink-0 text-xs text-faint-foreground tabular-nums">{span.duration}</span>
    </div>
  );
}

/** One receipt, verbatim. The only place a raw attribute is the headline. */
function SpanDetail({ span }: { span?: ReceiptSpan }) {
  if (!span) {
    return (
      <div className="rounded-xl border border-dashed border-border-strong bg-surface-2 p-6 text-center">
        <p className="text-base font-semibold">{product.receipts.empty}</p>
        <p className="mt-2 text-sm text-muted-foreground">{product.receipts.emptyNote}</p>
      </div>
    );
  }
  return (
    <>
      <div>
        <h2 className="text-eyebrow font-semibold uppercase text-faint-foreground">{product.receipts.selected}</h2>
        <p className="mt-1.5 font-mono text-base font-semibold">{span.name}</p>
        <p className="mt-1.5 text-sm text-muted-foreground">{product.receipts.selectedNote}</p>
      </div>
      {span.name === 'handshake.outcome' ? <FourChecks states={['pass', 'pass', 'pass', 'pass']} /> : null}
      <dl className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)] gap-x-3.5 gap-y-2.5 text-sm">
        {(span.attributes ?? []).map((attribute) => (
          <div key={attribute.label} className="contents">
            <dt className="text-muted-foreground">{attribute.label}</dt>
            <dd className="min-w-0">
              {attribute.kind === 'identifier' ? (
                <Identifier value={attribute.value} kind="digest" size="sm" />
              ) : attribute.kind === 'outcome' ? (
                <OutcomeBadge outcome={attribute.value as Exclude<Outcome, 'ERROR'>} />
              ) : (
                attribute.value
              )}
            </dd>
          </div>
        ))}
      </dl>
      <div className="rounded-xl border border-border bg-surface-2 p-4">
        <p className="text-eyebrow font-semibold uppercase text-faint-foreground">{product.receipts.worthTitle}</p>
        <p className="mt-2 text-sm text-muted-foreground">{product.receipts.worthNote}</p>
      </div>
      <div className="mt-auto flex gap-2.5">
        <button
          type="button"
          className="flex h-9 flex-1 items-center justify-center rounded-[0.5625rem] border border-border-strong bg-surface-1 px-3 text-sm font-semibold"
        >
          {product.receipts.showInSession}
        </button>
        <button
          type="button"
          className="flex h-9 flex-1 items-center justify-center rounded-[0.5625rem] border border-border-strong bg-surface-1 px-3 text-sm font-semibold"
        >
          {product.receipts.rawAttributes}
        </button>
      </div>
    </>
  );
}
