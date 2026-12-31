import { cva, type VariantProps } from 'class-variance-authority';
import { ElsewhereNote } from '@/components/primitives/ElsewhereNote';
import { operator } from '@/copy/operator';
import { cn } from '@/lib/cn';
import type { Role } from '@/lib/operator';
import { fill } from '@/lib/product/compose';

/**
 * The console's one button.
 *
 * Until this release every button on these screens was a line of utilities
 * written at the call site, which was fine while there were three of them and all
 * three were decorative (SUP-1344). The operator console has a button per flow
 * and each one *does* something, so the two shapes a reader has to tell apart —
 * the action that makes the node sign and the action that does not — are a
 * variant here rather than a classname somebody matched by eye.
 *
 * `tone="signing"` is the only filled one. One filled button per screen, and it
 * is always the one that makes the node sign something: a person who learns that
 * on the boundary screen knows what the filled button on the peers screen will do
 * before they read it.
 *
 * ## Why a destructive action is not red
 *
 * Revoking an approval, stopping a session and rotating a key are the three
 * actions that take something away, and every convention outside this product
 * would paint them red. They are not red here, and that is a decision rather than
 * an omission: `docs/visual-language.md` spends green, amber and red on the three
 * outcomes and on nothing else, because those three colours are the one piece of
 * vocabulary a viewer brings with them. A red `Revoke` beside a red `BLOCKED`
 * would make the colour mean two things on one screen.
 *
 * What guards them instead is stronger than a tint and works in grayscale: every
 * one of the three is **two steps**, and the second step is a sentence saying what
 * the first one will do. `undo` is the shape the first step takes — the same
 * outline as `quiet`, named so the grep for destructive actions finds them.
 */
const action = cva(
  'inline-flex shrink-0 items-center justify-center gap-2 rounded-[0.5625rem] px-3.5 text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-60',
  {
    variants: {
      tone: {
        /** Makes the node sign something. Filled, and the only filled one. */
        signing: 'border border-primary bg-primary text-primary-foreground hover:bg-primary/90',
        /** Reads, navigates, discards a draft. */
        quiet: 'border border-border-strong bg-surface-1 hover:bg-surface-2',
        /** Opens the confirmation of something that takes an approval away. */
        undo: 'border border-border-strong bg-surface-1 hover:bg-surface-2',
      },
      size: {
        md: 'h-9',
        lg: 'h-11 px-5 text-base',
      },
    },
    defaultVariants: { tone: 'quiet', size: 'md' },
  },
);

export interface ActionProps extends React.ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof action> {}

export function Action({ tone, size, className, type = 'button', ...rest }: ActionProps) {
  return <button type={type} className={cn(action({ tone, size }), className)} {...rest} />;
}

/** The same shape for something that navigates rather than acts. */
export function ActionLink({
  tone,
  size,
  className,
  ...rest
}: React.AnchorHTMLAttributes<HTMLAnchorElement> & VariantProps<typeof action>) {
  return <a className={cn(action({ tone, size }), className)} {...rest} />;
}

/**
 * Where a control would have been for a role that does not have it (SUP-1344).
 *
 * The rule it applies is the console's oldest one: **a deployment draws a control
 * only for something it can do**, and a role that may not apply a boundary cannot
 * do it however the button is styled. A `disabled` button with a `title` on it
 * would be a reason that does not exist on a touch device, in a screenshot or in
 * a recording — which is exactly how four dead controls reached the built
 * application.
 *
 * The note names the role the reader actually has, because "you may not do this"
 * and "you are signed in as a viewer" are different sentences and only the second
 * one tells them what to do about it.
 */
export function RoleNote({ note, role, className }: { note: string; role: Role; className?: string }) {
  return (
    <ElsewhereNote
      className={className}
      title={operator.elsewhere.roleTitle}
      note={fill(note, { role: operator.roles[role].label.toLowerCase() })}
    />
  );
}

/**
 * A two-step destructive action: the control, then the sentence and the answer.
 *
 * Inline rather than a dialog, for the reason the boundary's review is inline: a
 * confirmation drawn on top of the thing it is about asks the question with the
 * answer hidden behind it, and a person ends up pressing the second button on the
 * strength of having pressed the first.
 */
export function Confirm({
  title,
  impact,
  note,
  confirm,
  confirmNote,
  cancel,
  busy,
  busyLabel,
  confirmDisabled,
  onConfirm,
  onCancel,
  className,
}: {
  title: string;
  /**
   * What the action closes, counted by the node, and the first thing read.
   *
   * Optional because not every confirmation closes something; where it does —
   * a revoke drops that peer's agreements and stops the runs under them — the
   * number belongs above the explanation rather than inside it.
   */
  impact?: string;
  note: string;
  confirm: string;
  /** Who signs what the button does. See {@link SigningNote}. */
  confirmNote?: string;
  cancel: string;
  busy?: boolean;
  /** What the filled button says while the node is signing. */
  busyLabel?: string;
  /**
   * The second step, refused before it is taken.
   *
   * The node records a reason with every change it signs and refuses one without
   * it, so a confirmation whose reason is still empty is a confirmation the node
   * would answer 400 to. Disabled here rather than absent, because the button is
   * the thing the sentence above it is about: taking it away would leave a
   * confirmation with nothing to confirm (SUP-1405).
   */
  confirmDisabled?: boolean;
  /**
   * What the two steps do. Absent in a story, where this is a frame — the rule
   * every control on this surface follows.
   */
  onConfirm?: () => void;
  onCancel?: () => void;
  className?: string;
}) {
  return (
    <section aria-label={title} className={cn('rounded-xl border border-primary-border bg-surface-1 p-5', className)}>
      <h2 className="text-base font-semibold">{title}</h2>
      {impact === undefined ? null : <p className="mt-2 max-w-[84ch] text-base leading-relaxed">{impact}</p>}
      <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{note}</p>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Action
          tone="signing"
          disabled={busy === true || confirmDisabled === true}
          aria-busy={busy || undefined}
          {...(onConfirm === undefined ? {} : { onClick: onConfirm })}
        >
          {busy ? (busyLabel ?? confirm) : confirm}
        </Action>
        {busy ? null : (
          <Action tone="quiet" {...(onCancel === undefined ? {} : { onClick: onCancel })}>
            {cancel}
          </Action>
        )}
      </div>
      {confirmNote === undefined ? null : <SigningNote className="mt-2.5">{confirmNote}</SigningNote>}
    </section>
  );
}

/**
 * Who signs what the button above it does.
 *
 * The buttons on this surface used to read `Apply and sign`, `Revoke and sign`,
 * `Rotate and sign` — which is the one claim ADR-010 §2.6 forbids, in the
 * imperative, in the last place a person reads before they act. The officer
 * applies; the node signs, inside the perimeter, on their authorized request.
 * A button and a line under it is the smallest change that says both halves, and
 * `wording.spec.ts` now fails the build on `… and sign` so the shorter version
 * cannot come back.
 */
export function SigningNote({ children, className }: { children: React.ReactNode; className?: string }) {
  return <p className={cn('text-sm text-muted-foreground', className)}>{children}</p>;
}
