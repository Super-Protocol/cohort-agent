import { ElsewhereNote } from '@/components/primitives/ElsewhereNote';
import { Identifier, IdentifierProvider } from '@/components/primitives/Identifier';
import { product } from '@/copy/product';
import { cn } from '@/lib/cn';
import type { PeerRow } from '@/lib/product/compose';
import type { BoundarySlot, SessionSummary } from '@/lib/room';
import type { SelfSummary } from '@/lib/session';
import { BoundarySentence } from './BoundarySentence';
import { PeerTable } from './PeerTable';
import { PolicySource } from './PolicySource';
import { SessionsList } from './SessionsList';

/**
 * The screen an organization's own people live in.
 *
 * It answers one question — *what may our agent do, and with whom* — and the
 * boundary page answers it twice over: once as a sentence anybody can read, once
 * as the signed Cedar beside it. The two halves are the whole design; everything
 * else on the page exists to say who approved the sentence and when.
 *
 * ## Two pages behind one chrome (SUP-1312)
 *
 * The nav has always named more than one page. `view` is which of them is open:
 * the boundary, or the sessions this organization took part in — the page a
 * person lands on (CEO, 2026-12-29). The header, the nav and the chrome do not
 * move between them; only `main` and the aside do, and the aside belongs to the
 * boundary page because it is that page's other half.
 *
 * ## Why nothing here writes
 *
 * A boundary change is a newly signed policy set that the organization's privacy
 * officer produces and the node loads. So the two actions that would write say
 * where the writing happens (`proposeNote`, `downloadNote`) instead of doing it,
 * and the sentence is rendered read-only. A console that could edit the sentence
 * would be claiming the authority the signature exists to deny.
 *
 * Saying it is the whole of it: a note carries no reason unless it is **on the
 * frame**. Until SUP-1344 those two notes were `title` attributes of three
 * `disabled` buttons — invisible on a touch device, in a screenshot and in the
 * video, on a control that read as an ordinary button. Where a note is given,
 * this screen draws the note and no button; where none is, the actions are live
 * and the design's own three buttons are there.
 */
export type ConsoleNavKey = keyof typeof product.console.nav;

export function OrganizationConsole({
  organization,
  slots,
  source,
  peers,
  sessions = [],
  sessionHrefs,
  view = 'boundary',
  hrefs = {},
  editable = true,
  proposeNote,
  downloadNote,
  className,
}: {
  organization: SelfSummary;
  slots: readonly BoundarySlot[];
  /** The signed set, file by file, as the officer wrote it. */
  source: readonly { file: string; text: string }[];
  peers: readonly PeerRow[];
  /** The sessions list, for `view="sessions"`. */
  sessions?: readonly SessionSummary[];
  /** Where each session opens, by session id. A session with no entry is not a link. */
  sessionHrefs?: Readonly<Record<string, string | undefined>>;
  view?: 'boundary' | 'sessions';
  /** Where each nav item goes. An item with no href is not a link. */
  hrefs?: Partial<Record<ConsoleNavKey | 'home', string>>;
  /** A boundary a reader may not change is still a boundary they must read. */
  editable?: boolean;
  /**
   * Why "propose a change" does not write. Its presence replaces both header
   * actions with the sentence, on the frame (SUP-1344).
   */
  proposeNote?: string;
  /**
   * Why the download is the node's job. Its presence replaces the download with
   * the sentence, on the frame (SUP-1344).
   */
  downloadNote?: string;
  className?: string;
}) {
  const active: ConsoleNavKey = view === 'sessions' ? 'sessions' : 'boundary';

  return (
    /* Identifiers on this page are Radix tooltip triggers; one outside a
       provider throws (SUP-1312). */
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
            <span className="block truncate text-base font-semibold">{organization.name}</span>
            <span className="block truncate text-xs text-muted-foreground">{product.console.title}</span>
          </span>
          <div className="ml-auto flex items-center gap-3">
            <span className="flex h-7 items-center rounded-full border border-synthetic-border bg-synthetic-surface px-2.5 text-xs font-medium text-synthetic">
              {product.app.syntheticBadge}
            </span>
            {/* Both write actions, or neither and the sentence below instead. */}
            {proposeNote === undefined ? (
              <>
                <button
                  type="button"
                  className="flex h-9 items-center rounded-[0.5625rem] border border-border-strong bg-surface-1 px-3.5 text-sm font-semibold"
                >
                  {product.console.changeHistory}
                </button>
                <button
                  type="button"
                  className="flex h-9 items-center rounded-[0.5625rem] border border-primary bg-primary px-3.5 text-sm font-semibold text-primary-foreground"
                >
                  {product.console.proposeChange}
                </button>
              </>
            ) : null}
          </div>
        </header>

        <div className="grid min-h-0 flex-1 grid-cols-[16rem_minmax(0,1fr)]">
          <Nav organization={organization} active={active} hrefs={hrefs} />
          {view === 'sessions' ? (
            <main className="scroll-pane scroll-shade [--shade-surface:var(--background)] flex min-h-0 flex-col gap-6 overflow-y-auto p-8">
              <SessionsList sessions={sessions} hrefs={sessionHrefs} />
            </main>
          ) : (
            <div className="grid min-h-0 grid-cols-[minmax(0,1fr)_32rem]">
              <main className="scroll-pane scroll-shade [--shade-surface:var(--background)] flex min-h-0 flex-col gap-6 overflow-y-auto p-8">
                <div className="flex items-start gap-4">
                  <div className="min-w-0 flex-1">
                    <h1 className="text-[1.75rem] leading-tight font-semibold tracking-tight">
                      {product.console.boundaryTitle}
                    </h1>
                    <p className="mt-2 max-w-[72ch] text-base text-muted-foreground">{product.console.boundaryLede}</p>
                  </div>
                  <span className="shrink-0 rounded-full border border-admitted-border bg-admitted-surface px-2.5 py-1 text-xs font-semibold text-admitted">
                    {product.console.activeVersion}
                  </span>
                </div>

                {/* Three states, and the difference between them matters: the
                  sentence when the node served its values; the officer's own
                  rules when it served a policy set but not the sentence; and
                  "no boundary" only when there is really none, because a node
                  serves nothing at all before a signed set is loaded. */}
                {slots.length > 0 ? (
                  <BoundarySentence slots={slots} editable={editable} />
                ) : organization.rules !== undefined && organization.rules.length > 0 ? (
                  <section className="rounded-xl border border-border bg-surface-1 p-6">
                    <h2 className="text-eyebrow font-semibold uppercase text-faint-foreground">
                      {product.console.boundaryRulesTitle}
                    </h2>
                    <ul className="mt-3.5 grid gap-2.5">
                      {organization.rules.map((rule) => (
                        <li key={rule.id} className="flex items-start gap-3">
                          <span
                            className={cn(
                              'mt-0.5 shrink-0 rounded-full border px-2 py-0.5 text-xs font-semibold',
                              rule.effect === 'permit'
                                ? 'border-primary-border bg-primary-surface text-primary'
                                : 'border-blocked-border bg-blocked-surface text-blocked',
                            )}
                          >
                            {rule.effect}
                          </span>
                          <span className="min-w-0 text-base">{rule.text}</span>
                        </li>
                      ))}
                    </ul>
                    <p className="mt-4 text-sm text-muted-foreground">{product.console.boundaryRulesNote}</p>
                  </section>
                ) : (
                  <div className="rounded-xl border border-dashed border-border-strong bg-surface-2 p-8 text-center">
                    <p className="text-base font-semibold">{product.console.boundaryEmpty}</p>
                    <p className="mx-auto mt-2 max-w-96 text-sm text-muted-foreground">
                      {product.console.boundaryEmptyNote}
                    </p>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-5 *:min-w-0">
                  <div className="rounded-xl border border-border bg-surface-1 p-4">
                    <p className="text-eyebrow font-semibold uppercase text-faint-foreground">
                      {product.console.approvedBy}
                    </p>
                    <p className="mt-2 text-base font-semibold">{organization.policyApprovedBy}</p>
                    <p className="mt-1.5 text-sm text-muted-foreground">{product.console.signatureNote}</p>
                  </div>
                  <div className="rounded-xl border border-border bg-surface-1 p-4">
                    <p className="text-eyebrow font-semibold uppercase text-faint-foreground">
                      {product.console.meaningHash}
                    </p>
                    <p className="mt-2">
                      {organization.policyHash ? (
                        <Identifier value={organization.policyHash} kind="policyHash" />
                      ) : null}
                    </p>
                    <p className="mt-1.5 text-sm text-muted-foreground">{product.console.meaningHashNote}</p>
                  </div>
                </div>

                {/* Where a change is made, since this console does not make one.
                    It stands where the header's two buttons would have been read
                    (SUP-1344). */}
                {proposeNote === undefined ? null : (
                  <ElsewhereNote title={product.console.changeTitle} note={proposeNote} />
                )}

                {/* `#peers`: the Overview's `IETF RATS` row is labelled *Peers*
                    and opens this console, which starts at the boundary with this
                    table below the fold. */}
                <PeerTable peers={peers} id="peers" />
              </main>

              <aside className="flex min-h-0 flex-col gap-4 border-l border-border bg-surface-1 p-6">
                {source.length === 0 ? (
                  <div className="min-h-0 flex-1 rounded-xl border border-dashed border-border-strong bg-surface-2 p-6">
                    <p className="text-base font-semibold">{product.console.sourceEmpty}</p>
                    <p className="mt-2 text-sm text-muted-foreground">{product.console.sourceEmptyNote}</p>
                  </div>
                ) : (
                  <PolicySource files={source} className="min-h-0 flex-1" />
                )}
                {/* The card says what changed in this version. `downloadNote` is
                    the button's own note and belongs to the button (SUP-1335). */}
                <div className="shrink-0 rounded-xl border border-border bg-surface-1 p-4">
                  <p className="text-eyebrow font-semibold uppercase text-faint-foreground">
                    {product.console.changedTitle}
                  </p>
                  <p className="mt-2 text-sm text-muted-foreground">{product.console.changedNote}</p>
                </div>
                {/* The download, or where the set is served from instead. */}
                {downloadNote === undefined ? (
                  <button
                    type="button"
                    className="flex h-9 shrink-0 items-center justify-center rounded-[0.5625rem] border border-border-strong bg-surface-1 px-3.5 text-sm font-semibold"
                  >
                    {product.console.downloadSet}
                  </button>
                ) : (
                  <ElsewhereNote className="shrink-0" title={product.console.setTitle} note={downloadNote} />
                )}
              </aside>
            </div>
          )}
        </div>
      </div>
    </IdentifierProvider>
  );
}

const GROUPS: { label: string; items: ConsoleNavKey[] }[] = [
  { label: product.console.nav.organization, items: ['overview', 'boundary', 'versions', 'peers'] },
  { label: product.console.nav.activity, items: ['sessions', 'receipts', 'passports'] },
];

function Nav({
  organization,
  active,
  hrefs,
}: {
  organization: SelfSummary;
  active: ConsoleNavKey;
  hrefs: Partial<Record<ConsoleNavKey | 'home', string>>;
}) {
  /* An item with nowhere to go is not drawn at all.
   *
   * It was already not a link — "a nav of six dead links is what made the old
   * board read as a mock-up" — but it kept the shape, the size and the colour of
   * the three that are, so six of seven items looked alike and four of them did
   * nothing when clicked (SUP-1344). A page this release does not have is of a
   * piece with everything else on these screens: nothing is drawn rather than
   * something assumed. The design's full nav is what a deployment that serves
   * those pages passes `hrefs` for, and the stories still show it whole. */
  const groups = GROUPS.map((group) => ({
    label: group.label,
    items: group.items.filter((item) => item === active || hrefs[item] !== undefined),
  })).filter((group) => group.items.length > 0);

  return (
    <nav className="flex min-h-0 flex-col gap-1 border-r border-border bg-surface-1 p-3">
      {groups.map((group) => (
        <div key={group.label} className="contents">
          <p className="px-3 pt-4 pb-1.5 text-eyebrow font-semibold uppercase text-faint-foreground">{group.label}</p>
          {group.items.map((item) => {
            const label = product.console.nav[item];
            const current = item === active;
            const className = cn(
              'flex h-9.5 items-center rounded-[0.5625rem] px-3 text-sm',
              current ? 'bg-surface-3 font-semibold text-foreground' : 'font-medium text-muted-foreground',
            );
            const href = hrefs[item];
            return href === undefined || current ? (
              <span key={item} aria-current={current ? 'page' : undefined} className={className}>
                {label}
              </span>
            ) : (
              <a key={item} href={href} className={className}>
                {label}
              </a>
            );
          })}
        </div>
      ))}
      <div className="mt-auto rounded-xl border border-border bg-surface-1 p-3.5">
        <p className="text-eyebrow font-semibold uppercase text-faint-foreground">{product.console.deployment}</p>
        <p className="mt-1.5 text-sm">{product.console.deploymentRunning}</p>
        <p className="mt-1.5">
          <Identifier value={organization.evidenceDigest} kind="digest" size="sm" tone="muted" />
        </p>
      </div>
    </nav>
  );
}
