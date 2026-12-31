'use client';

import { useId } from 'react';
import { operator } from '@/copy/operator';
import { cn } from '@/lib/cn';
import type { Identity, Impact } from '@/lib/operator';
import { plural } from '@/lib/operator';
import { fill } from '@/lib/product/compose';
import { Action } from './Action';

/**
 * Every "you are about to change something" page of this console, in one shape.
 *
 * The boundary, a peer approval, a revocation, the sampling, the model endpoint,
 * the organization's name, its identity provider: six screens, one order of
 * facts, because a person who has applied one change should recognise the shape
 * of the next one before reading it.
 *
 * ## The order, and why it is that order
 *
 * 1. **What it does to what is open.** Applying is not "a sentence changes": it
 *    closes every agreement made under the old rule and stops every run under
 *    one (ADR-010 §4.2). On the concept frames that sat third and grey, and the
 *    CEO's review (2026-12-31) moved it here, with the node's own counts.
 * 2. **What exactly changes** — the diff, the evidence card, the field. Passed
 *    in as children, because that is the only part that differs.
 * 3. **Why**, in the officer's own words. Required by the apply endpoint; only
 *    its hash is published.
 * 4. **Who it is recorded as**, in one line, with the rest under `Details`.
 *    Five lines of receipt anatomy on the screen where somebody is deciding is
 *    five lines nobody reads (CEO).
 * 5. **One filled button**, and it says `Apply` — not "Apply and sign". The
 *    officer applies; the node signs. The line under the button is who signs.
 */
export function ApplyPanel({
  identity,
  title,
  note,
  impact,
  action,
  actionNote = operator.apply.signsIt,
  tone = 'signing',
  busy = false,
  busyLabel,
  cancel,
  children,
  className,
}: {
  identity: Identity;
  title: string;
  /** One line under the title: what this change is, not what it costs. */
  note?: string;
  /** The consequence, already counted into a sentence by the caller. */
  impact: string;
  action: string;
  actionNote?: string;
  tone?: 'signing' | 'undo';
  busy?: boolean;
  busyLabel?: string;
  /** The way back, where there is one. */
  cancel?: string;
  /** What exactly changes: the diff, the evidence, the field. */
  children?: React.ReactNode;
  className?: string;
}) {
  const reasonField = useId();

  return (
    <section
      className={cn(
        'rounded-xl border p-6',
        tone === 'undo' ? 'border-blocked-border bg-surface-1' : 'border-primary-border bg-surface-1',
        className,
      )}
      aria-label={title}
    >
      <h2 className="text-xl leading-tight font-semibold">{title}</h2>

      {/* First, and in the foreground colour: this is the sentence a person
          needs before they look at anything else on the page. */}
      <p className="mt-3 max-w-[84ch] text-base leading-relaxed">{impact}</p>
      {note === undefined ? null : (
        <p className="mt-2 max-w-[84ch] text-sm leading-relaxed text-muted-foreground">{note}</p>
      )}

      {children === undefined ? null : <div className="mt-5">{children}</div>}

      {busy ? null : (
        <div className="mt-5 flex flex-col gap-1.5">
          <label htmlFor={reasonField} className="text-eyebrow font-semibold uppercase text-faint-foreground">
            {operator.apply.reason}
          </label>
          <input
            id={reasonField}
            type="text"
            readOnly
            placeholder={operator.apply.reasonPlaceholder}
            className="h-11 max-w-[60ch] rounded-[0.5625rem] border border-border-strong bg-surface-2 px-3.5 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          />
        </div>
      )}

      <div className="mt-5 border-t border-border pt-4">
        <p className="text-sm">
          <span className="text-muted-foreground">{operator.apply.recordedAs}: </span>
          <span className="font-semibold">{identity.name}</span>
          <span className="text-muted-foreground">
            {' · '}
            {operator.roles[identity.role].label}
            {' · '}
            {fill(operator.header.via, { provider: identity.provider })}
          </span>
        </p>
        <p className="mt-1.5 text-sm text-muted-foreground">{operator.apply.receipt}</p>
        {/* The anatomy of the receipt is one disclosure away: a reader who wants
            it is an auditor, and a reader who does not is deciding something. */}
        <details className="mt-2 text-sm">
          <summary className="cursor-pointer text-muted-foreground underline underline-offset-2">
            {operator.apply.details}
          </summary>
          <p className="mt-2 max-w-[84ch] leading-relaxed text-muted-foreground">{operator.apply.detailsBody}</p>
        </details>
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <Action tone={tone} size="lg" disabled={busy} aria-busy={busy || undefined}>
          {busy ? (busyLabel ?? action) : action}
        </Action>
        {busy || cancel === undefined ? null : <Action tone="quiet">{cancel}</Action>}
        <p className="text-sm text-muted-foreground">{actionNote}</p>
      </div>
    </section>
  );
}

/** `Applying closes 2 open agreements and stops 1 running session. …` */
export function impactSentence(
  impact: Impact | undefined,
  template: string,
  none: string,
  values: Record<string, string> = {},
) {
  if (impact === undefined || (impact.agreements === 0 && impact.sessions === 0)) return fill(none, values);
  return fill(template, {
    ...values,
    agreements: plural(impact.agreements, operator.apply.openAgreements),
    sessions: plural(impact.sessions, operator.apply.runningSessions),
  });
}
