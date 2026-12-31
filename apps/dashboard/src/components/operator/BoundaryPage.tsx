import { BoundarySentence } from '@/components/console/BoundarySentence';
import { PolicySource } from '@/components/console/PolicySource';
import { ElsewhereNote } from '@/components/primitives/ElsewhereNote';
import { Identifier } from '@/components/primitives/Identifier';
import { operator } from '@/copy/operator';
import { product } from '@/copy/product';
import { cn } from '@/lib/cn';
import type { BoundaryPreview, DraftSlot, Identity, Impact } from '@/lib/operator';
import { may } from '@/lib/operator';
import { fill } from '@/lib/product/compose';
import type { BoundarySlot } from '@/lib/room';
import { Action, ActionLink } from './Action';
import { ApplyPanel, impactSentence } from './ApplyPanel';
import { CedarPreview, HashChange } from './CedarPreview';
import { ConsoleMain, PageHead } from './ConsoleShell';
import { DraftSentence } from './DraftSentence';
import { StandardChip } from './StandardChip';

/**
 * The boundary page, through the one flow this release exists for: a sentence an
 * officer changes, and a node that signs the change inside the perimeter.
 *
 * ## Six stages, and no two of them look alike
 *
 * `applied` — what the node is running and signed. `draft` — what this person has
 * typed and nobody has signed. `review` — what the node compiled out of the
 * draft, with the hash it would have. `signing` — the node is signing, inside the
 * perimeter, on this person's authorization. `signed` — it did, and here is the
 * receipt. `refused` — it did not, nothing changed, and here is why.
 *
 * They are one component because they are one screen: the officer never leaves
 * the page the sentence is on, and the aside beside the sentence is the only
 * thing that changes under them — the signed Cedar while nothing is being
 * changed, the compiled diff from the moment something is.
 *
 * ## Why the confirmation is not a dialog
 *
 * The thing being confirmed is the diff. A modal that covers the diff to ask
 * "are you sure?" asks the question with the answer hidden behind it, and the
 * officer ends up pressing the button on the strength of having pressed the
 * previous one. So `review` is the page itself: the sentence as it will read, the
 * compiled set beside it, both hashes, who it will be recorded as — and one
 * filled button under all of it.
 */
export type BoundaryStage = 'applied' | 'draft' | 'review' | 'signing' | 'signed' | 'refused' | 'custom';

/**
 * Why an apply did not happen.
 *
 * `expired` is the sign-in running out between the review and the apply;
 * `stale` is the compare-and-swap — somebody else applied a change while this
 * one was being reviewed, and the node refuses a set compiled against a hash
 * that is no longer in force (ADR-010 §2.2). They are different sentences
 * because they are different next actions.
 */
export type RefusedReason = 'expired' | 'stale';

export function BoundaryPage({
  identity,
  slots,
  draft,
  preview,
  source,
  approvedBy,
  appliedHash,
  appliedWhen,
  newVersion,
  openSlot,
  stage = 'applied',
  impact,
  refused = 'expired',
  receiptHref,
  historyHref,
}: {
  identity: Identity;
  /** The applied sentence: what the node is running. */
  slots: readonly BoundarySlot[];
  /** The draft, for every stage after `applied`. */
  draft?: readonly DraftSlot[];
  /** What the node compiled out of the draft, and the hash it would have. */
  preview?: BoundaryPreview;
  /** The signed set, file by file, as the officer signed it. */
  source: readonly { file: string; text: string }[];
  approvedBy: string;
  appliedHash: string;
  /** When the applied version was signed, and on whose authorization. */
  appliedWhen?: string;
  /** The version `signed` produced. */
  newVersion?: string;
  openSlot?: string;
  stage?: BoundaryStage;
  /** What applying would close, as the node counts it (ADR-010 §4.2). */
  impact?: Impact;
  refused?: RefusedReason;
  receiptHref?: string;
  historyHref?: string;
}) {
  const officer = may(identity.role, 'boundary');
  const sentence =
    stage === 'custom' ? (
      <section className="rounded-xl border border-border-strong bg-surface-2 p-6">
        <h2 className="text-xl leading-tight font-semibold">{operator.boundary.custom.title}</h2>
        <p className="mt-2 max-w-[84ch] text-sm leading-relaxed text-muted-foreground">
          {operator.boundary.custom.note}
        </p>
      </section>
    ) : stage === 'applied' || stage === 'signed' ? (
      <AppliedSentence slots={slots} approvedBy={approvedBy} when={appliedWhen} provider={identity.provider} />
    ) : (
      <DraftSentence
        slots={draft ?? []}
        openSlot={stage === 'draft' ? openSlot : undefined}
        mode={stage === 'draft' ? 'draft' : 'review'}
      />
    );

  return (
    <div className="grid min-h-0 grid-cols-[minmax(0,1fr)_32rem]">
      <ConsoleMain>
        <PageHead title={operator.boundary.title} lede={operator.boundary.lede}>
          <StageChip stage={stage} appliedHash={appliedHash} />
          {/* The one control this console was missing. It is drawn for the role
              that has it and for no other; a viewer gets the sentence that says
              whose it is, under the sentence it is about (SUP-1344). */}
          {officer && stage === 'applied' ? <Action tone="quiet">{operator.boundary.edit}</Action> : null}
        </PageHead>

        {sentence}

        {officer ? null : (
          <ElsewhereNote
            title={operator.boundary.edit}
            note={identity.role === 'operator' ? operator.boundary.editNoteOperator : operator.boundary.editNoteViewer}
          />
        )}

        {stage === 'draft' ? (
          <div className="flex items-center gap-3">
            <Action tone="signing">{operator.boundary.draftReview}</Action>
            <Action tone="quiet">{operator.boundary.draftDiscard}</Action>
            <p className="text-sm text-muted-foreground">{operator.boundary.draftNote}</p>
          </div>
        ) : null}

        {stage === 'review' || stage === 'signing' ? (
          <ApplyPanel
            identity={identity}
            title={stage === 'signing' ? operator.boundary.signing.title : operator.boundary.review.title}
            note={stage === 'signing' ? operator.boundary.signing.note : operator.boundary.review.note}
            impact={impactSentence(impact, operator.boundary.review.impact, operator.boundary.review.impactNone)}
            action={operator.boundary.review.apply}
            busy={stage === 'signing'}
            busyLabel={operator.boundary.signing.step}
            cancel={operator.boundary.review.cancel}
          >
            {preview === undefined ? null : (
              <p className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm">
                <span className="text-muted-foreground">{operator.boundary.review.hash}</span>
                <Identifier value={preview.hashNow} kind="policyHash" size="sm" tone="muted" />
                <span aria-hidden="true" className="text-faint-foreground">
                  &rarr;
                </span>
                <Identifier value={preview.hashNext} kind="policyHash" size="sm" />
                <span className="w-full text-muted-foreground">{operator.boundary.review.peersNote}</span>
              </p>
            )}
          </ApplyPanel>
        ) : null}

        {stage === 'signed' ? (
          <section className="rounded-xl border border-admitted-border bg-admitted-surface p-6">
            <h2 className="text-base font-semibold text-admitted">{operator.boundary.applied2.title}</h2>
            <p className="mt-2 max-w-[72ch] text-sm text-muted-foreground">
              {fill(operator.boundary.applied2.note, { version: newVersion ?? '' })}
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-3">
              {receiptHref === undefined ? null : (
                <ActionLink href={receiptHref}>{operator.boundary.applied2.receipt}</ActionLink>
              )}
              {historyHref === undefined ? null : (
                <ActionLink href={historyHref}>{operator.boundary.applied2.history}</ActionLink>
              )}
            </div>
          </section>
        ) : null}

        {stage === 'refused' ? (
          <section className="rounded-xl border border-blocked-border bg-blocked-surface p-6">
            <h2 className="text-base font-semibold text-blocked">{operator.boundary.refused.title}</h2>
            <p className="mt-2 max-w-[72ch] text-sm text-muted-foreground">{operator.boundary.refused.note}</p>
            <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">
              {refused === 'stale' ? operator.boundary.refused.reasonStale : operator.boundary.refused.reasonExpired}
            </p>
            <Action tone="signing" className="mt-4">
              {refused === 'stale' ? operator.boundary.refused.actionStale : operator.boundary.refused.action}
            </Action>
          </section>
        ) : null}

        <div className="grid grid-cols-2 gap-5 *:min-w-0">
          {/* Both cards are about the set in force. Under a draft they read as
              "this draft is approved" unless they say which set they mean, and
              that is exactly how the concept frames read (CEO, 2026-12-31). */}
          <div className="rounded-xl border border-border bg-surface-1 p-4">
            <p className="text-eyebrow font-semibold uppercase text-faint-foreground">
              {operator.boundary.currentlyApplied}
            </p>
            <p className="mt-2 text-base font-semibold">
              <span className="font-normal text-muted-foreground">{operator.boundary.approvedBy} </span>
              {approvedBy}
            </p>
            <p className="mt-1.5 text-sm text-muted-foreground">{product.console.signatureNote}</p>
          </div>
          <div className="rounded-xl border border-border bg-surface-1 p-4">
            <p className="text-eyebrow font-semibold uppercase text-faint-foreground">
              {operator.boundary.currentlyApplied} &middot; {product.console.meaningHash}
            </p>
            <p className="mt-2">
              <Identifier value={appliedHash} kind="policyHash" />
            </p>
            <p className="mt-1.5 text-sm text-muted-foreground">{product.console.meaningHashNote}</p>
          </div>
        </div>
      </ConsoleMain>

      <aside className="flex min-h-0 flex-col gap-4 border-l border-border bg-surface-1 p-6">
        {/* `Cedar` sits on the rule both engines evaluate, which is the thing
            that *is* Cedar — never on the boundary's title (CTO, 2026-12-31). */}
        <div className="flex shrink-0 items-center justify-end">
          <StandardChip id="cedar" />
        </div>
        {stage === 'applied' || stage === 'signed' || preview === undefined ? (
          <PolicySource files={source} className="min-h-0 flex-1" />
        ) : (
          <>
            <CedarPreview lines={preview.lines} className="min-h-0 flex-1" />
            <HashChange now={preview.hashNow} next={preview.hashNext} className="shrink-0" />
          </>
        )}
      </aside>
    </div>
  );
}

/**
 * What state the thing on this page is in — not what state the deployment is in.
 *
 * The chip read `Applied`, in green, above a block that said *Draft — not
 * signed, not recorded* (CTO review, 2026-12-31). Two states on one screen, and
 * the green one was about something the reader could not see from there. The
 * deployment's own state is in the nav, under "This deployment", where it has
 * always been.
 *
 * Green is reserved for the two stages where what is on the page *is* what the
 * node is running; a draft and a review are the product's primary blue, which is
 * the colour of something in hand.
 */
function StageChip({ stage, appliedHash }: { stage: BoundaryStage; appliedHash: string }) {
  if (stage === 'custom') {
    return (
      <span className="flex h-7 items-center rounded-full border border-border-strong bg-surface-2 px-2.5 text-xs font-semibold text-muted-foreground">
        {operator.boundary.stage.handWritten}
      </span>
    );
  }
  const applied = stage === 'applied' || stage === 'signed' || stage === 'refused';
  if (applied) {
    return (
      <span className="flex h-7 items-center rounded-full border border-admitted-border bg-admitted-surface px-2.5 text-xs font-semibold text-admitted">
        {operator.boundary.stage.applied}
      </span>
    );
  }
  /* Editing: the chip stops talking about the page — the block below already
     says it is a draft — and says which rule is being served meanwhile, with
     its hash. */
  return (
    <span className="flex h-7 items-center gap-2 rounded-full border border-border-strong bg-surface-2 px-2.5 text-xs font-semibold text-muted-foreground">
      {operator.boundary.stage.runningNow}
      <code className="font-mono tracking-tight">{appliedHash.slice(0, 8)}</code>
    </span>
  );
}

/** The sentence the node is running, with the signature it is running under. */
function AppliedSentence({
  slots,
  approvedBy,
  when,
  provider,
  className,
}: {
  slots: readonly BoundarySlot[];
  approvedBy: string;
  when?: string;
  /** The identity provider that authorized the change, when a person made it. */
  provider?: string;
  className?: string;
}) {
  return (
    <section className={cn('grid gap-2', className)}>
      <BoundarySentence slots={slots} editable={false} />
      {when === undefined ? null : (
        <p className="px-1 text-sm text-muted-foreground">
          {fill(operator.boundary.appliedBy, { when, who: approvedBy })}
          {provider === undefined ? null : (
            <>
              {' \u00b7 '}
              {fill(operator.boundary.authorizedThrough, { provider })}
            </>
          )}
        </p>
      )}
    </section>
  );
}
