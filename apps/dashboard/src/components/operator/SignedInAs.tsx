import { cva } from 'class-variance-authority';
import { Identifier } from '@/components/primitives/Identifier';
import { operator } from '@/copy/operator';
import { cn } from '@/lib/cn';
import { type Identity, type Role, sessionStateOf } from '@/lib/operator';
import { fill } from '@/lib/product/compose';
import { Action, ActionLink } from './Action';
import { StandardChip } from './StandardChip';

/**
 * Who is signed in, and what that lets them do — the one thing every screen of
 * this console gains over the read-only one.
 *
 * It is in the header of the Session Room and Receipts too, because those screens
 * are behind the same door now and a person who cannot see which door they came
 * through cannot tell why a control is missing.
 *
 * The role is a **word, not a colour**: three roles in three tints is a legend a
 * reader has to learn, and the word fits in the space the tint would have taken.
 * The officer's pill carries the one accent this design allows outside the three
 * outcomes, because that is the role whose presence changes what the screen does.
 */
const pill = cva('inline-flex h-6 items-center rounded-full border px-2 text-xs font-semibold', {
  variants: {
    role: {
      officer: 'border-primary-border bg-primary-surface text-primary',
      operator: 'border-border-strong bg-surface-2 text-foreground',
      viewer: 'border-border bg-surface-2 text-muted-foreground',
    },
  },
  defaultVariants: { role: 'viewer' },
});

export function RoleBadge({ role, className }: { role: Role; className?: string }) {
  return <span className={cn(pill({ role }), className)}>{operator.roles[role].label}</span>;
}

export function SignedInAs({ identity, className }: { identity: Identity; className?: string }) {
  return (
    <div className={cn('flex min-w-0 items-center gap-2.5', className)}>
      <div className="min-w-0 text-right">
        <p className="truncate text-sm font-semibold">{identity.name}</p>
        <p className="truncate text-xs text-muted-foreground">
          {fill(operator.header.via, { provider: identity.provider })}
        </p>
      </div>
      <RoleBadge role={identity.role} />
    </div>
  );
}

/**
 * The whole of `GET /internal/console/whoami`, as a panel on the overview.
 *
 * Five facts and one of them is the honest one: the receipt of anything this
 * person authorizes carries a hash of their account and no name at all
 * (ADR-010 §2.3). A console that showed only the display name would leave a
 * reader thinking their name is in a published document, and a console that
 * showed only the hash would be unreadable. It shows both and says which is
 * which.
 */
export function WhoAmI({ identity, className }: { identity: Identity; className?: string }) {
  const header = operator.header;
  return (
    <section className={cn('rounded-xl border border-border bg-surface-1 p-6', className)} aria-label={header.whoTitle}>
      <h2 className="text-xl leading-tight font-semibold">{header.whoTitle}</h2>
      <dl className="mt-5 grid grid-cols-2 gap-5 *:min-w-0">
        <div>
          <dt className="text-eyebrow font-semibold uppercase text-faint-foreground">{header.signedInAs}</dt>
          <dd className="mt-1.5 truncate text-base font-semibold">{identity.name}</dd>
        </div>
        <div>
          <dt className="text-eyebrow font-semibold uppercase text-faint-foreground">{header.role}</dt>
          <dd className="mt-1.5 flex flex-wrap items-center gap-2">
            <RoleBadge role={identity.role} />
            <span className="text-sm text-muted-foreground">{operator.roles[identity.role].may}</span>
          </dd>
        </div>
        <div>
          <dt className="flex items-center gap-2 text-eyebrow font-semibold uppercase text-faint-foreground">
            <span className="truncate">{header.provider}</span>
            {/* The standard this whole panel exists because of: the token was
                issued and checked under it. One chip, on the fact it is about. */}
            <StandardChip id="oauth" />
          </dt>
          <dd className="mt-1.5 truncate text-sm">{identity.provider}</dd>
        </div>
        <div>
          <dt className="text-eyebrow font-semibold uppercase text-faint-foreground">{header.authorizedUntil}</dt>
          <dd className="mt-1.5 text-sm tabular-nums">
            {fill(operator.session.minutes, { count: Math.max(identity.expiresInMinutes, 0) })}
          </dd>
        </div>
        <div className="col-span-2 border-t border-border pt-4">
          <dt className="text-eyebrow font-semibold uppercase text-faint-foreground">{header.subject}</dt>
          <dd className="mt-1.5">
            <Identifier value={identity.subjectHash} kind="policyHash" size="sm" />
            <span className="mt-1.5 block max-w-[72ch] text-sm leading-relaxed text-muted-foreground">
              {header.subjectNote}
            </span>
          </dd>
        </div>
      </dl>
    </section>
  );
}

/**
 * A session running out, or already out, said once and at the top.
 *
 * Both states are ordinary: Keycloak's access tokens live five minutes and the
 * dashboard refreshes silently while it can (ADR-010 §1.5). What a person has to
 * be told is the moment the refresh stops being possible — and the sentence has
 * to say that a draft is not lost, because the fear that it is is what makes
 * somebody apply a half-finished change in a hurry.
 *
 * `aria-live="polite"`: it appears while a person is reading something else, and
 * a banner that appears silently above the thing you are typing into is a banner
 * a screen-reader user meets for the first time when their session has already
 * gone.
 */
export function SessionBanner({
  identity,
  href,
  className,
}: {
  identity: Identity;
  /**
   * Where authenticating again happens, which is the provider and not this
   * origin (`/auth/login`). Absent in a story, where the banner is a frame.
   */
  href?: string;
  className?: string;
}) {
  const state = sessionStateOf(identity);
  if (state === 'active') return null;
  const copy = operator.session;
  const expired = state === 'expired';

  return (
    <section
      aria-live="polite"
      className={cn('rounded-xl border border-primary-border bg-primary-surface p-5', className)}
    >
      <h2 className="text-base font-semibold text-primary">
        {expired
          ? copy.expiredTitle
          : fill(copy.expiringTitle, { minutes: fill(copy.minutes, { count: identity.expiresInMinutes }) })}
      </h2>
      <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">
        {expired ? copy.expiredNote : copy.expiringNote}
      </p>
      {href === undefined ? (
        <Action tone="signing" className="mt-4">
          {expired ? copy.expiredAction : copy.expiringAction}
        </Action>
      ) : (
        <ActionLink tone="signing" href={href} className="mt-4">
          {expired ? copy.expiredAction : copy.expiringAction}
        </ActionLink>
      )}
    </section>
  );
}

/**
 * The node wants a fresh authentication before it signs (ADR-010 §6).
 *
 * Its own panel and not a disabled apply button, because a person who cannot tell
 * *why* the apply is refusing will try it again. It sits where the apply would
 * have been and names how long ago they actually authenticated — `auth_time`,
 * which a silent refresh does not move.
 */
export function StepUpNote({ identity, href, className }: { identity: Identity; href?: string; className?: string }) {
  const copy = operator.session;
  /* A `div` and not a `section`: a `section` with an accessible name is a
     `region` landmark, and the settings screens put one of these under every
     officer section — two on the organization screen, which axe fails as
     `landmark-unique` and a screen-reader user meets as two identically named
     regions. The heading inside is what makes it navigable (SUP-1405). */
  return (
    <div className={cn('rounded-xl border border-primary-border bg-surface-1 p-5', className)}>
      <h3 className="text-base font-semibold">{copy.stepUpTitle}</h3>
      <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">
        {fill(copy.stepUpNote, {
          ago: fill(copy.minutes, { count: identity.authenticatedMinutesAgo }),
        })}
      </p>
      {href === undefined ? (
        <Action tone="signing" className="mt-4">
          {copy.stepUpAction}
        </Action>
      ) : (
        <ActionLink tone="signing" href={href} className="mt-4">
          {copy.stepUpAction}
        </ActionLink>
      )}
    </div>
  );
}
