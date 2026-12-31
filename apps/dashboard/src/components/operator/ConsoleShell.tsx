import { Identifier, IdentifierProvider } from '@/components/primitives/Identifier';
import { operator } from '@/copy/operator';
import { product } from '@/copy/product';
import { cn } from '@/lib/cn';
import type { Identity } from '@/lib/operator';
import { Action, ActionLink } from './Action';
import { SignedInAs } from './SignedInAs';

/**
 * The chrome every signed-in screen of the operator console shares.
 *
 * It is the read-only console's chrome (SUP-1309) with one thing added and
 * nothing moved: the person who is signed in, their role, and the way out. The
 * nav, the organization block and the deployment card are where they were,
 * because an operator who learned this console read-only should not have to
 * learn where anything is a second time.
 *
 * **A nav item with nowhere to go is not drawn** — the rule of SUP-1344, kept:
 * the console grows one page at a time and a dead link is what made the first
 * board read as a mock-up. The nav does *not* change with the role, because
 * every role may read every page; what changes with the role is which controls
 * the page inside draws at all.
 */
export type NavKey = keyof typeof operator.nav;

const GROUPS: { label: string; items: NavKey[] }[] = [
  {
    label: operator.nav.organization,
    items: ['overview', 'boundary', 'history', 'peers', 'sources', 'agent', 'settings'],
  },
  { label: operator.nav.activity, items: ['sessions', 'receipts', 'passports'] },
];

export function ConsoleShell({
  identity,
  organizationName,
  evidenceDigest,
  active,
  hrefs = {},
  signOutHref,
  children,
  className,
}: {
  identity: Identity;
  organizationName: string;
  /** The deployment's own proof, as the nav's foot has always carried it. */
  evidenceDigest?: string;
  active: NavKey;
  /** Where each nav item goes. An item with no href is not a link, and not drawn. */
  hrefs?: Partial<Record<NavKey | 'home', string>>;
  /**
   * Where signing out happens (`/auth/logout`), which ends the session at the
   * provider too.
   *
   * A prop rather than a constant because this shell is mounted in stories, where
   * there is no route behind it: a frame draws the control and a page gives it
   * somewhere to go — the rule every other control on this surface follows.
   */
  signOutHref?: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <IdentifierProvider>
      <div className={cn('flex h-full min-h-0 flex-col bg-background', className)}>
        <header className="flex h-18 shrink-0 items-center gap-6 border-b border-border bg-surface-1 px-7">
          {hrefs.home ? (
            <a href={hrefs.home} className="text-base font-semibold">
              {product.app.name}
            </a>
          ) : (
            <span className="text-base font-semibold">{product.app.name}</span>
          )}
          <span className="min-w-0 border-l border-border pl-6">
            <span className="block truncate text-base font-semibold">{organizationName}</span>
            <span className="block truncate text-xs text-muted-foreground">{product.console.title}</span>
          </span>
          <div className="ml-auto flex min-w-0 items-center gap-4">
            <span className="flex h-7 shrink-0 items-center rounded-full border border-synthetic-border bg-synthetic-surface px-2.5 text-xs font-medium text-synthetic">
              {product.app.syntheticBadge}
            </span>
            <SignedInAs identity={identity} className="border-l border-border pl-4" />
            {signOutHref === undefined ? (
              <Action>{operator.header.signOut}</Action>
            ) : (
              <ActionLink href={signOutHref}>{operator.header.signOut}</ActionLink>
            )}
          </div>
        </header>

        <div className="grid min-h-0 flex-1 grid-cols-[16rem_minmax(0,1fr)]">
          <nav className="flex min-h-0 flex-col gap-1 border-r border-border bg-surface-1 p-3">
            {GROUPS.map((group) => {
              const items = group.items.filter((item) => item === active || hrefs[item] !== undefined);
              if (items.length === 0) return null;
              return (
                <div key={group.label} className="contents">
                  <p className="px-3 pt-4 pb-1.5 text-eyebrow font-semibold uppercase text-faint-foreground">
                    {group.label}
                  </p>
                  {items.map((item) => {
                    const current = item === active;
                    const classes = cn(
                      'flex h-9.5 items-center rounded-[0.5625rem] px-3 text-sm',
                      current ? 'bg-surface-3 font-semibold text-foreground' : 'font-medium text-muted-foreground',
                    );
                    const href = hrefs[item];
                    return href === undefined || current ? (
                      <span key={item} aria-current={current ? 'page' : undefined} className={classes}>
                        {operator.nav[item]}
                      </span>
                    ) : (
                      <a key={item} href={href} className={classes}>
                        {operator.nav[item]}
                      </a>
                    );
                  })}
                </div>
              );
            })}
            {evidenceDigest === undefined ? null : (
              <div className="mt-auto rounded-xl border border-border bg-surface-1 p-3.5">
                <p className="text-eyebrow font-semibold uppercase text-faint-foreground">
                  {product.console.deployment}
                </p>
                <p className="mt-1.5 text-sm">{product.console.deploymentRunning}</p>
                <p className="mt-1.5">
                  <Identifier value={evidenceDigest} kind="digest" size="sm" tone="muted" />
                </p>
              </div>
            )}
          </nav>
          {children}
        </div>
      </div>
    </IdentifierProvider>
  );
}

/**
 * The scrolling column every page of this console puts its content in.
 *
 * `*:shrink-0` is load-bearing and not tidiness. A flex column of a definite
 * height shrinks its items to fit, so on a page whose panels are taller than the
 * frame every panel was squeezed and its text drawn over the panel below it —
 * caught on the peers screen, where the approved table printed over the
 * pinned-root card (SUP-1389). The column scrolls; its contents keep their size.
 */
export function ConsoleMain({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <main
      className={cn(
        'scroll-pane scroll-shade [--shade-surface:var(--background)] flex min-h-0 flex-col gap-6 overflow-y-auto p-8 *:shrink-0',
        className,
      )}
    >
      {children}
    </main>
  );
}

/** The title and lede every page carries, so the ten-second read is the same read. */
export function PageHead({
  title,
  lede,
  children,
}: {
  title: string;
  lede: string;
  /** The page's own badge or action, on the title's line. */
  children?: React.ReactNode;
}) {
  return (
    <div className="flex items-start gap-4">
      <div className="min-w-0 flex-1">
        <h1 className="text-[1.75rem] leading-tight font-semibold tracking-tight">{title}</h1>
        <p className="mt-2 max-w-[72ch] text-base text-muted-foreground">{lede}</p>
      </div>
      {children === undefined ? null : <div className="flex shrink-0 items-center gap-3">{children}</div>}
    </div>
  );
}
