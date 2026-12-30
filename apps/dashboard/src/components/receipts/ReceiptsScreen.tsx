import { ElsewhereNote } from '@/components/primitives/ElsewhereNote';
import { Identifier, IdentifierProvider } from '@/components/primitives/Identifier';
import { OutcomeBadge } from '@/components/primitives/OutcomeBadge';
import { ReceiptDocument } from '@/components/primitives/ReceiptDocument';
import { FourChecks } from '@/components/room/FourChecks';
import { product } from '@/copy/product';
import { cn } from '@/lib/cn';
import type { ReceiptGroup, ReceiptSpan, VerifyCheck } from '@/lib/room';
import type { Outcome } from '@/lib/session';
import { CheckList } from './CheckList';
import { VerifyClaim } from './VerifyClaim';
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
  claim,
  load,
  checks,
  groups,
  selectedId,
  pinnedNote,
  onSelect,
  transcriptHref,
  rerunNote,
  downloadNote,
  className,
}: {
  /**
   * What `verify` concluded, or nothing at all.
   *
   * Absent until a run has happened: verify runs on a machine that was not part
   * of the session, so a session can hold every receipt it will ever hold and
   * still have no verdict. The receipts are shown either way; the banner says
   * which of the two this is, and never draws a verdict nobody produced.
   */
  verdict?: Verdict;
  anchor?: string;
  /** What this bundle is: receipts, nodes, when. Shown next to the title. */
  anchorNote?: string;
  /**
   * What the session is doing, for the banner and the header while there is no
   * verdict — `Session running · 47 receipts written so far` and its sentence,
   * composed from node state by `verifyClaimOf` (SUP-1355).
   *
   * Absent on a screen with no node behind it: a story, the design review, a
   * picture of this screen. Those are the only places the old "No verify run yet"
   * empty state is still drawn, because a deployment always knows which of the
   * two sentences is true of it.
   */
  claim?: { headline: string; note: string; headerNote: string };
  /**
   * The control that loads a `verify` report into the browser, in the header.
   *
   * A node rather than a prop pair because it is the one stateful thing on this
   * screen — a panel, a file, a URL, a refusal — and this component is a
   * projection of what it is given (`LoadReport`, rendered by `LiveReceipts`).
   */
  load?: React.ReactNode;
  /** When the anchor was pinned, which is the fact that makes it an anchor. */
  pinnedNote?: string;
  checks: readonly VerifyCheck[];
  groups: readonly ReceiptGroup[];
  /** Which receipt is open in the third column. */
  selectedId: string;
  /** Opens a receipt in the third column. Absent where the screen is a picture. */
  onSelect?: (id: string) => void;
  /** Where the run's own transcript is, in the camera form the CLI printed it. */
  transcriptHref?: string;
  /**
   * Why this screen cannot re-run verify. Its presence replaces the action with
   * the sentence, on the frame (SUP-1344), and it is the honest answer: verify
   * runs on a machine that was not part of the session, which is what makes its
   * verdict worth anything.
   */
  rerunNote?: string;
  /**
   * Why the bundle is downloaded from the node. Its presence replaces the action
   * with the sentence, on the frame (SUP-1344).
   */
  downloadNote?: string;
  className?: string;
}) {
  const selected = groups.flatMap((group) => group.spans).find((span) => span.id === selectedId);
  /* A receipt's seal turns green only under a VERIFIED verdict, because that is
     the only verdict that says every receipt in this bundle was read and held.
     Under INCOMPLETE a receipt is missing and under NOT VERIFIED a check failed,
     and in neither case does this screen know *which* receipts survived — so
     none of them is sealed. A tile that went green on the node's own say-so
     would be the one place the proof surface asserted its own proof. */
  const sealed = verdict === 'VERIFIED';

  return (
    /* Identifiers are the content of the third column, and every one of them is
       a Radix tooltip trigger: one outside a provider throws (SUP-1312). */
    <IdentifierProvider>
      <div className={cn('@container/screen flex h-full min-h-0 flex-col bg-background', className)}>
        <header className="@max-stage/screen:h-16 @max-stage/screen:px-5 flex h-18 shrink-0 items-center gap-6 border-b border-border bg-surface-1 px-7">
          <span className="text-base font-semibold">{product.app.name}</span>
          <span className="min-w-0 border-l border-border pl-6">
            <span className="block truncate text-base font-semibold">{product.receipts.title}</span>
            {/* The same shape in both states: what is in this bundle and when the
                session opened. A header reading "No verify run yet" over a receipt
                list filling up in front of the reader was half of SUP-1355 — and a
                header repeating the banner's own sentence 100px below it was the
                first fix for it (Design Engineer, 2026-12-30), which left the
                reader with the one fact twice and the bundle's facts nowhere. */}
            <span className="block truncate text-xs text-muted-foreground">
              {anchorNote ?? claim?.headerNote ?? product.receipts.noRun}
            </span>
          </span>
          <div className="ml-auto flex items-center gap-3">
            {load}
            {transcriptHref ? (
              <a
                href={transcriptHref}
                className="flex h-9 items-center rounded-[0.5625rem] border border-border-strong bg-surface-1 px-3.5 text-sm font-semibold"
              >
                {product.receipts.verdict.transcript}
              </a>
            ) : null}
            {/* Each action, or the sentence under the checks instead — never a
                button whose only reason to exist is a tooltip (SUP-1344). */}
            {downloadNote === undefined ? (
              <button
                type="button"
                className="flex h-9 items-center rounded-[0.5625rem] border border-border-strong bg-surface-1 px-3.5 text-sm font-semibold"
              >
                {product.receipts.verdict.download}
              </button>
            ) : null}
            {rerunNote === undefined ? (
              <button
                type="button"
                className="flex h-9 items-center rounded-[0.5625rem] border border-primary bg-primary px-3.5 text-sm font-semibold text-primary-foreground"
              >
                {product.receipts.verdict.rerun}
              </button>
            ) : null}
          </div>
        </header>

        <div className="@max-stage/screen:gap-4 @max-stage/screen:p-5 grid min-h-0 flex-1 grid-rows-[auto_minmax(0,1fr)] gap-5 p-7">
          {verdict === undefined || anchor === undefined ? (
            /* No verdict, and three different screens: a live node says what its
               session is doing, and a picture of this screen with no node behind
               it keeps the empty state it was designed with (SUP-1355). */
            claim === undefined ? (
              <section className="rounded-xl border border-dashed border-border-strong bg-surface-2 p-5">
                <h1 className="text-[1.75rem] leading-tight font-semibold tracking-tight">{product.receipts.noRun}</h1>
                <p className="mt-1.5 max-w-[86ch] text-base text-muted-foreground">{product.receipts.noRunNote}</p>
              </section>
            ) : (
              <VerifyClaim headline={claim.headline} note={claim.note} />
            )
          ) : (
            <VerifyVerdict verdict={verdict} anchor={anchor} anchorNote={pinnedNote ?? ''} />
          )}
          {/* On a laptop the ten steps take the width back from the two columns
              beside them, which both scroll anyway: a step list that wraps every
              row to two lines is what pushed `psi`, `model` and `laboratories`
              out of the panel at 1440 (SUP-1337). */}
          <div className="@max-stage/screen:grid-cols-[minmax(0,40fr)_minmax(0,34fr)_minmax(0,26fr)] @max-stage/screen:gap-4 grid min-h-0 grid-cols-[minmax(0,34fr)_minmax(0,40fr)_minmax(0,28fr)] gap-5">
            <Column scrolls label={product.receipts.checksTitle}>
              {/* No run, no steps: the list of what verify checked is the run's, and
                  an empty list of ten ticks would be a screen inventing one.
                  Why this slot does not repeat the banner's sentence, which it
                  used to: `checksNoRunNote` (SUP-1345). */}
              {checks.length === 0 ? (
                <div className="rounded-xl border border-dashed border-border-strong bg-surface-2 p-6">
                  <p className="text-base font-semibold">{product.receipts.checksTitle}</p>
                  <p className="mt-2 text-sm text-muted-foreground">{product.receipts.checksNoRunNote}</p>
                </div>
              ) : (
                /* `shrink-0`, because the column scrolls: a flex item that may
                   shrink below its own content gets a box shorter than the ten
                   steps and paints the rest of them over the notes beneath it
                   (SUP-1337). What is longer than the panel is reached by
                   scrolling it, which is what the panel is for. */
                <CheckList checks={checks} className="shrink-0" />
              )}
              {/* What this screen does not do, and where it is done instead —
                  the column that is already about the reach of the proof.

                  Pinned to the bottom only once the ten checks are above it: with
                  no run the column was a card at the top, 550px of nothing, and
                  three notes at the floor — on the screen that exists to stop
                  looking unfinished mid-session, that gap was the last thing still
                  saying "nothing here yet" (Design Engineer, 2026-12-30). */}
              <div className={cn('grid shrink-0 gap-3.5', checks.length > 0 && 'mt-auto')}>
                {rerunNote === undefined ? null : (
                  <ElsewhereNote title={product.receipts.rerunTitle} note={rerunNote} />
                )}
                {downloadNote === undefined ? null : (
                  <ElsewhereNote title={product.receipts.downloadTitle} note={downloadNote} />
                )}
                <div className="rounded-xl border border-border bg-surface-1 p-4">
                  <p className="text-eyebrow font-semibold uppercase text-faint-foreground">
                    {product.receipts.notCheckedTitle}
                  </p>
                  <p className="mt-2 text-sm text-muted-foreground">{product.receipts.notCheckedNote}</p>
                </div>
              </div>
            </Column>

            <Column scrolls label={product.receipts.spansTitle}>
              <h2 className="text-eyebrow font-semibold uppercase text-faint-foreground">
                {product.receipts.spansTitle}
              </h2>
              {groups.length === 0 ? (
                <div className="rounded-xl border border-dashed border-border-strong bg-surface-2 p-6 text-center">
                  <p className="text-base font-semibold">{product.receipts.empty}</p>
                  <p className="mx-auto mt-2 max-w-96 text-sm text-muted-foreground">{product.receipts.emptyNote}</p>
                </div>
              ) : null}
              {groups.map((group) => (
                /* `grid-cols-1` and not a bare `grid`: an implicit column is
                   sized to the widest row's max-content, so in a narrower
                   column the rows ran past the panel's own edge instead of
                   truncating the way the row is built to (SUP-1337). */
                <section key={group.title} className="grid grid-cols-1 gap-1.5">
                  <h3 className="text-eyebrow font-semibold uppercase text-muted-foreground">{group.title}</h3>
                  {group.spans.map((span) => (
                    <SpanRow
                      key={span.id}
                      span={span}
                      sealed={sealed}
                      selected={span.id === selectedId}
                      onSelect={onSelect === undefined ? undefined : () => onSelect(span.id)}
                    />
                  ))}
                </section>
              ))}
            </Column>

            <Column scrolls label={product.receipts.selected}>
              <SpanDetail span={selected} sealed={sealed} />
            </Column>
          </div>
        </div>
      </div>
    </IdentifierProvider>
  );
}

function Column({ children, scrolls, label }: { children: React.ReactNode; scrolls?: boolean; label: string }) {
  return (
    <section
      aria-label={label}
      tabIndex={scrolls ? 0 : undefined}
      className={cn(
        'flex min-h-0 flex-col gap-3.5 rounded-xl border border-border bg-surface-1 px-5 py-4',
        scrolls && 'scroll-pane scroll-shade overflow-y-auto',
      )}
    >
      {children}
    </section>
  );
}

/**
 * One receipt in the list.
 *
 * A row that can open its receipt is a button; a row on a screen that is a
 * picture of this one stays a `div`, so the stories and the design check render
 * exactly what the design signed off and the live screen is the one that is
 * operable.
 */
function SpanRow({
  span,
  sealed,
  selected,
  onSelect,
}: {
  span: ReceiptSpan;
  /** Whether verify read this bundle and it held — see `sealed` above. */
  sealed: boolean;
  selected: boolean;
  onSelect?: () => void;
}) {
  const className = cn(
    'flex w-full items-center gap-2.5 rounded-[0.5625rem] border px-3 py-2.5 text-left',
    selected ? 'border-primary-border bg-primary-surface' : 'border-border bg-surface-1',
  );
  const content = (
    <>
      <ReceiptDocument
        state={sealed ? 'verified' : 'claimed'}
        label={sealed ? product.receipts.document.verified : product.receipts.document.claimed}
      />
      <span className="grid min-w-0 flex-1 gap-1">
        <span className="flex min-w-0 items-center gap-2.5">
          <span className="shrink-0 font-mono text-sm font-semibold">{span.name}</span>
          <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">{span.detail}</span>
          <span className="shrink-0 text-xs text-faint-foreground tabular-nums">{span.duration}</span>
        </span>
        {/* What a refusal was, on a line of its own: where it stopped, and
            whether it was asked again (SUP-1363).

            Neither belongs in the line above. `detail` is the slot that
            truncates, and the stage appended to it cost the row its `BLOCKED` at
            1440; the chip beside it left `detail` 0px, which is below the width
            at which a line should drop its text rather than tease three
            characters of it (`ELLIPSIS_FLOOR`, CTO 2026-12-30). On its own line
            each has the row's full width, which is what a run of twenty-one
            identical refusals needs to be readable at all. */}
        {span.refusal === undefined && span.retried === undefined ? null : (
          <span className="flex min-w-0 items-center gap-2.5">
            <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{span.refusal}</span>
            {span.retried === undefined ? null : (
              <span className="shrink-0 rounded-full border border-border-strong bg-surface-2 px-2 py-0.5 text-xs font-semibold text-muted-foreground">
                {span.retried}
              </span>
            )}
          </span>
        )}
      </span>
    </>
  );
  if (onSelect === undefined) {
    return (
      <div aria-current={selected ? 'true' : undefined} className={className}>
        {content}
      </div>
    );
  }
  return (
    <button type="button" aria-current={selected ? 'true' : undefined} onClick={onSelect} className={className}>
      {content}
    </button>
  );
}

/** One receipt, verbatim. The only place a raw attribute is the headline. */
function SpanDetail({ span, sealed }: { span?: ReceiptSpan; sealed: boolean }) {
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
        <p className="mt-1.5 flex items-center gap-2">
          <ReceiptDocument
            size="md"
            state={sealed ? 'verified' : 'claimed'}
            label={sealed ? product.receipts.document.verified : product.receipts.document.claimed}
          />
          <span className="min-w-0 truncate font-mono text-base font-semibold">{span.name}</span>
        </p>
        <p className="mt-1.5 text-sm text-muted-foreground">{product.receipts.selectedNote}</p>
      </div>
      {/* This peer's own four checks, or nothing: the strip is drawn from the
          board's handshake for the peer the receipt names, and a receipt the
          screen has no peer for gets no strip rather than four passes. */}
      {span.checks ? <FourChecks states={span.checks} /> : null}
      {/* Three rules, and every one of them is load-bearing (SUP-1336).
          The key column takes the width its keys ask for, because `cohort.` and a
          two-part name is most of them and a fixed 9rem column cut every
          `cohort.cedar.*` key in half. The value column keeps a 7.5rem floor, so a
          long key can never squeeze a digest out of the panel. And `min-w-0
          break-words` on both cells, because a grid item is otherwise at least as
          wide as its longest unbreakable word — which is how a key came to be laid
          out over the value beside it, neither of them readable. A key that still
          does not fit wraps; it is never shortened, because it is what a reader
          re-hashing the bundle will find. */}
      <dl className="grid grid-cols-[minmax(0,auto)_minmax(7.5rem,1fr)] gap-x-3.5 gap-y-2.5 text-sm">
        {(span.attributes ?? []).map((attribute) => (
          <div key={attribute.label} className="contents">
            <dt className="min-w-0 break-words text-muted-foreground">{attribute.label}</dt>
            <dd className="min-w-0 break-words">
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
