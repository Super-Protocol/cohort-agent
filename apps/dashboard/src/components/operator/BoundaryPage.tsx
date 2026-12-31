'use client';

import { useId } from 'react';
import { BoundarySentence } from '@/components/console/BoundarySentence';
import { PolicySource } from '@/components/console/PolicySource';
import { ElsewhereNote } from '@/components/primitives/ElsewhereNote';
import { Identifier } from '@/components/primitives/Identifier';
import { operator } from '@/copy/operator';
import { product } from '@/copy/product';
import { cn } from '@/lib/cn';
import type { BoundaryPreview, DraftSlot, Identity } from '@/lib/operator';
import { may } from '@/lib/operator';
import { fill } from '@/lib/product/compose';
import type { BoundarySlot } from '@/lib/room';
import { Action, ActionLink } from './Action';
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
export type BoundaryStage = 'applied' | 'draft' | 'review' | 'signing' | 'signed' | 'refused';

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
  refused?: RefusedReason;
  receiptHref?: string;
  historyHref?: string;
}) {
  const officer = may(identity.role, 'boundary');
  const sentence =
    stage === 'applied' || stage === 'signed' ? (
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
          <StageChip stage={stage} />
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
          <ReviewAndSign identity={identity} preview={preview} signing={stage === 'signing'} />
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
          <div className="rounded-xl border border-border bg-surface-1 p-4">
            <p className="text-eyebrow font-semibold uppercase text-faint-foreground">{product.console.approvedBy}</p>
            <p className="mt-2 text-base font-semibold">{approvedBy}</p>
            <p className="mt-1.5 text-sm text-muted-foreground">{product.console.signatureNote}</p>
          </div>
          <div className="rounded-xl border border-border bg-surface-1 p-4">
            <p className="text-eyebrow font-semibold uppercase text-faint-foreground">{product.console.meaningHash}</p>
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
function StageChip({ stage }: { stage: BoundaryStage }) {
  const applied = stage === 'applied' || stage === 'signed' || stage === 'refused';
  const label = applied
    ? operator.boundary.stage.applied
    : stage === 'signing'
      ? operator.boundary.stage.signing
      : stage === 'review'
        ? operator.boundary.stage.review
        : operator.boundary.stage.draft;
  return (
    <span
      className={cn(
        'flex h-7 items-center rounded-full border px-2.5 text-xs font-semibold',
        applied
          ? 'border-admitted-border bg-admitted-surface text-admitted'
          : 'border-primary-border bg-primary-surface text-primary',
      )}
    >
      {label}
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

/**
 * What the officer is about to sign, and the one button that signs it.
 *
 * Four facts, in the order the question is asked: what it will say, what hash
 * peers will see, what that means for them, and whose name the receipt will
 * carry. The button is last because it is the answer, not the question.
 */
function ReviewAndSign({
  identity,
  preview,
  signing,
}: {
  identity: Identity;
  preview?: BoundaryPreview;
  signing: boolean;
}) {
  const review = operator.boundary.review;
  const reasonField = useId();
  return (
    <section className="rounded-xl border border-primary-border bg-surface-1 p-6" aria-label={review.title}>
      <h2 className="text-xl leading-tight font-semibold">
        {signing ? operator.boundary.signing.title : review.title}
      </h2>
      <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">
        {signing ? operator.boundary.signing.note : review.note}
      </p>

      {signing ? null : (
        <div className="mt-5 flex flex-col gap-1.5">
          <label htmlFor={reasonField} className="text-eyebrow font-semibold uppercase text-faint-foreground">
            {review.reason}
          </label>
          <input
            id={reasonField}
            type="text"
            readOnly
            placeholder={review.reasonPlaceholder}
            className="h-11 rounded-[0.5625rem] border border-border-strong bg-surface-2 px-3.5 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          />
          <p className="text-sm text-muted-foreground">{review.reasonNote}</p>
        </div>
      )}

      <dl className="mt-5 grid grid-cols-2 gap-5 *:min-w-0">
        <div>
          <dt className="text-eyebrow font-semibold uppercase text-faint-foreground">{review.peers}</dt>
          <dd className="mt-2 text-sm leading-relaxed text-muted-foreground">{review.peersNote}</dd>
        </div>
        <div>
          <dt className="text-eyebrow font-semibold uppercase text-faint-foreground">{review.recordedAs}</dt>
          <dd className="mt-2 text-sm">
            <span className="font-semibold">{identity.name}</span>
            <span className="text-muted-foreground">
              {' · '}
              {operator.roles[identity.role].label}
              {' · '}
              {fill(operator.header.via, { provider: identity.provider })}
            </span>
            <span className="mt-1.5 block leading-relaxed text-muted-foreground">{review.recordedNote}</span>
          </dd>
        </div>
      </dl>

      {preview === undefined ? null : (
        <p className="mt-5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm">
          <span className="text-muted-foreground">{review.hash}</span>
          <Identifier value={preview.hashNow} kind="policyHash" size="sm" tone="muted" />
          <span aria-hidden="true" className="text-faint-foreground">
            &rarr;
          </span>
          <Identifier value={preview.hashNext} kind="policyHash" size="sm" />
        </p>
      )}

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <Action tone="signing" size="lg" disabled={signing} aria-busy={signing || undefined}>
          {signing ? operator.boundary.signing.step : review.apply}
        </Action>
        {signing ? null : <Action tone="quiet">{review.cancel}</Action>}
      </div>
    </section>
  );
}
