import { product } from '@/copy/product';
import { cn } from '@/lib/cn';
import type { SessionSummary } from '@/lib/room';

/**
 * The page a person actually lands on (CEO, 2026-12-29).
 *
 * Deliberately a plain table: it is the index, not the story. One row per
 * collaboration, with who took part, how it ended and whether a `verify` run has
 * confirmed it. The empty state says what will put a row here, because a console
 * on a node that has never been asked anything is the common first screen.
 *
 * An index whose rows do not open anything is not an index (SUP-1344), so a
 * session this deployment can show is a link over its whole row. `hrefs` is
 * keyed by session id rather than derived here: which sessions a deployment can
 * open is the deployment's fact — a node holds one session and the Session Room
 * is that one — and a row for a session nobody can open stays a row rather than
 * a link to a page that would have to invent it.
 */
export function SessionsList({
  sessions,
  hrefs = {},
  heading = true,
  className,
}: {
  sessions: readonly SessionSummary[];
  /** Where each session opens, by session id. A session with no entry is not a link. */
  hrefs?: Readonly<Record<string, string | undefined>>;
  /**
   * Whether this table carries its own title (SUP-1420).
   *
   * `false` where a page already said it: the operator console's sessions screen
   * opens with `PageHead` reading *Sessions*, and a table that drew its own `h1`
   * under it gave that page two first-level headings with the same word in them —
   * which a screen reader announces as two screens and a reader reads as a
   * duplication. The table is still a named `region`, by the same word, so it is
   * no less reachable for not repeating it.
   */
  heading?: boolean;
  className?: string;
}) {
  return (
    <section className={cn('grid gap-3', className)} aria-label={heading ? undefined : product.console.sessionsTitle}>
      {heading ? (
        <div>
          <h1 className="text-2xl leading-tight font-semibold tracking-tight">{product.console.sessionsTitle}</h1>
          <p className="mt-1.5 text-sm text-muted-foreground">{product.console.sessionsLede}</p>
        </div>
      ) : null}
      {sessions.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border-strong bg-surface-2 p-8 text-center">
          <p className="text-base font-semibold">{product.console.sessionsEmpty}</p>
          <p className="mx-auto mt-2 max-w-96 text-sm text-muted-foreground">{product.console.sessionsEmptyNote}</p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-border bg-surface-1">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="bg-surface-2 text-eyebrow uppercase text-faint-foreground">
                <th className="px-4 py-3 text-left font-semibold">{product.console.sessionColumns.session}</th>
                <th className="px-4 py-3 text-left font-semibold">{product.console.sessionColumns.participants}</th>
                <th className="px-4 py-3 text-left font-semibold">{product.console.sessionColumns.result}</th>
                <th className="px-4 py-3 text-left font-semibold">{product.console.sessionColumns.outcome}</th>
                <th className="px-4 py-3 text-left font-semibold">{product.console.sessionColumns.verdict}</th>
                <th className="px-4 py-3 text-left font-semibold">{product.console.sessionColumns.when}</th>
              </tr>
            </thead>
            <tbody>
              {sessions.map((session) => (
                /* The row is the hit area, and the link in its first cell is
                   what spans it (`after:inset-0`): one target, one tab stop, and
                   the row itself answers the hover. */
                <tr
                  key={session.id}
                  className="relative border-t border-border has-[a:hover]:bg-surface-2 has-[a:focus-visible]:bg-surface-2"
                >
                  {/* The id whole, in both branches, the same rule the header follows: a
                      session id is a name a deployment chose (`s-${pack.organization}`,
                      `COHORT_SESSION_ID`) and cutting it to twelve characters turned a
                      row's own name into a prefix of it, with the rest reachable nowhere —
                      no `title`, no tooltip (SUP-1350). `break-all` is what keeps a long
                      one inside its column. */}
                  <th scope="row" className="px-4 py-3 text-left font-mono text-xs font-medium break-all">
                    {hrefs[session.id] === undefined ? (
                      session.id
                    ) : (
                      <a
                        href={hrefs[session.id]}
                        className="text-primary after:absolute after:inset-0 after:content-['']"
                      >
                        <span className="sr-only">{product.console.openSession}: </span>
                        {session.id}
                      </a>
                    )}
                  </th>
                  <td className="px-4 py-3 text-muted-foreground">{session.participants.join(' · ')}</td>
                  <td className="px-4 py-3">
                    <SessionEnd end={session.end} />
                  </td>
                  <td className="px-4 py-3 text-muted-foreground tabular-nums">
                    {session.outcomes.admitted} · {session.outcomes.declined} · {session.outcomes.blocked}
                  </td>
                  <td className="px-4 py-3">
                    {session.verdict ? (
                      <span
                        className={cn(
                          'rounded-md border px-2 py-1 text-xs font-semibold',
                          session.verdict === 'VERIFIED'
                            ? 'border-admitted-border bg-admitted-surface text-admitted'
                            : session.verdict === 'INCOMPLETE'
                              ? 'border-declined-border bg-declined-surface text-declined'
                              : 'border-blocked-border bg-blocked-surface text-blocked',
                        )}
                      >
                        {session.verdict}
                      </span>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-muted-foreground">
                    {session.startedAt} · {session.duration}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/**
 * What the session itself produced.
 *
 * A session with three laboratories has three handshake outcomes and one
 * result, so this column is the session's own end state and the outcomes live
 * in the column beside it as counts (CTO, 2026-12-29).
 */
function SessionEnd({ end }: { end: SessionSummary['end'] }) {
  return (
    <span
      className={cn(
        'rounded-md border px-2 py-1 text-xs font-semibold',
        end === 'range'
          ? 'border-admitted-border bg-admitted-surface text-admitted'
          : end === 'suppressed'
            ? 'border-declined-border bg-declined-surface text-declined'
            : 'border-border bg-surface-2 text-muted-foreground',
      )}
    >
      {product.console.sessionEnd[end]}
    </span>
  );
}
