import { Identifier } from '@/components/primitives/Identifier';
import { operator } from '@/copy/operator';
import type { BoundaryGeneration, Identity } from '@/lib/operator';
import { may } from '@/lib/operator';
import { ActionLink } from './Action';
import { ConsoleMain, PageHead } from './ConsoleShell';
import { RoleBadge, SessionBanner } from './SignedInAs';
import { StandardChip } from './StandardChip';

/**
 * Every generation of the boundary this node has served, read from its own
 * receipts.
 *
 * It is the other half of "applied, not proposed": a console that can change the
 * rule has to show every change it made, from the same records an auditor would
 * read. Each row is one `boundary.applied` receipt — `change.generation`,
 * `policy.previous_hash`, `policy.hash`, `actor.role` and the time — with the
 * display name resolved out of the deployment's own private store, because the
 * published receipt carries a hash of the account and no name (ADR-010 §2.3).
 *
 * The row is ADR-010 §2.6's line, as a table: *when · who · what moved · meaning
 * hash old → new*. A table and not a list of sentences because the column that
 * makes this screen worth having is **what moved**, and a reader scanning for the
 * change that raised the smallest group should find it by running down one
 * column rather than by reading forty sentences.
 *
 * **Append-only, and the page says so.** Rolling back is applying an earlier
 * sentence again — a new generation, a new signature, a new receipt. A row that
 * disappeared when somebody undid it would be a history that cannot be audited,
 * which is the one thing this table is for.
 */
export function HistoryPage({
  identity,
  generations,
  receiptHrefs = {},
  rollbackHrefs = {},
  signInHref,
}: {
  identity: Identity;
  /** Newest first, as the ledger serves them. */
  generations: readonly BoundaryGeneration[];
  /** Where each receipt opens, by span id. One with no entry is not a link. */
  receiptHrefs?: Readonly<Record<string, string | undefined>>;
  /**
   * Where rolling back to a generation opens its sentence as a draft, by
   * generation.
   *
   * A rollback is an **apply**, not an undo: it opens the boundary editor with
   * that generation's sentence in it, and the officer reviews the diff and the
   * hash and applies it like any other change, under a new signature and a new
   * receipt (ADR-010 §2.6). So it is a link to the editor rather than a button
   * that does something from here.
   *
   * A generation with no entry draws no control: the sentence of an older
   * generation is walked back through the moves the node recorded between each
   * pair of them (`slotsAtOf`), and a history with a gap in it cannot be walked.
   * A rollback offered from a reconstruction with a hole in it would put a
   * sentence on screen that no generation ever was.
   */
  rollbackHrefs?: Readonly<Record<number, string | undefined>>;
  /** Where authenticating again happens, for a session that is running out. */
  signInHref?: string;
}) {
  const officer = may(identity.role, 'boundary.apply');
  const copy = operator.history;

  return (
    <ConsoleMain>
      <SessionBanner identity={identity} {...(signInHref === undefined ? {} : { href: signInHref })} />
      <PageHead title={copy.title} lede={copy.lede} />

      {generations.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border-strong bg-surface-2 p-8 text-center">
          <p className="text-base font-semibold">{copy.empty}</p>
          <p className="mx-auto mt-2 max-w-96 text-sm text-muted-foreground">{copy.emptyNote}</p>
        </div>
      ) : (
        <>
          <div className="overflow-hidden rounded-xl border border-border bg-surface-1">
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="bg-surface-2 text-eyebrow uppercase text-faint-foreground">
                  <th className="px-4 py-3 text-left font-semibold">{copy.columns.generation}</th>
                  <th className="px-4 py-3 text-left font-semibold">{copy.columns.when}</th>
                  <th className="px-4 py-3 text-left font-semibold">{copy.columns.who}</th>
                  <th className="px-4 py-3 text-left font-semibold">{copy.columns.moved}</th>
                  <th className="px-4 py-3 text-left font-semibold">{copy.columns.hash}</th>
                  <th className="px-4 py-3 text-left font-semibold">
                    <span className="flex items-center gap-2">
                      <span>{copy.columns.receipt}</span>
                      {/* The format every one of these rows is written in. */}
                      <StandardChip id="otel" />
                    </span>
                  </th>
                  {officer ? <th className="px-4 py-3 text-left font-semibold">{copy.columns.rollback}</th> : null}
                </tr>
              </thead>
              <tbody>
                {generations.map((entry) => {
                  const href = entry.receiptSpanId === undefined ? undefined : receiptHrefs[entry.receiptSpanId];
                  return (
                    <tr key={entry.generation} className="border-t border-border align-top">
                      <th scope="row" className="px-4 py-3 text-left font-medium tabular-nums whitespace-nowrap">
                        {entry.generation}
                        {entry.current ? (
                          <span className="ml-2 inline-flex h-5 items-center rounded-full border border-admitted-border bg-admitted-surface px-2 text-xs font-semibold text-admitted">
                            {copy.current}
                          </span>
                        ) : null}
                      </th>
                      <td className="px-4 py-3 whitespace-nowrap text-muted-foreground">{entry.when}</td>
                      <td className="px-4 py-3">
                        {entry.anchored ? (
                          <span className="inline-flex h-5 items-center rounded-full border border-border bg-surface-2 px-2 text-xs font-medium text-muted-foreground">
                            {copy.anchored}
                          </span>
                        ) : (
                          <span className="flex flex-wrap items-center gap-2">
                            <span className="whitespace-nowrap">{entry.who}</span>
                            {/* The role the record carries, where it carries one.
                                A generation no console request produced has no
                                actor, and a badge there would name a role the
                                record does not have. */}
                            {entry.role === undefined ? null : <RoleBadge role={entry.role} />}
                          </span>
                        )}
                      </td>
                      <td className="max-w-[24rem] px-4 py-3 text-muted-foreground">{entry.moved}</td>
                      {/* Both halves of the hash change, which is what makes the
                          chain readable down the column: this row's previous
                          hash is the row below it, all the way to generation 0. */}
                      <td className="px-4 py-3">
                        <span className="flex flex-wrap items-center gap-1.5">
                          {entry.previousHash === undefined ? null : (
                            <>
                              <Identifier value={entry.previousHash} kind="policyHash" size="sm" tone="muted" />
                              <span aria-hidden="true" className="text-faint-foreground">
                                &rarr;
                              </span>
                            </>
                          )}
                          <Identifier value={entry.hash} kind="policyHash" size="sm" />
                        </span>
                      </td>
                      {/* The receipt itself, because these rows *are* receipts:
                          a `—` here said a generation had none, which would mean
                          this table was reading something else. Generation 0 is
                          the only row with nothing to show — nobody applied it
                          through a console. The span id is the receipt; `Open` is
                          there when this deployment serves a way into it. */}
                      <td className="px-4 py-3">
                        {entry.receiptSpanId === undefined ? (
                          <span className="text-muted-foreground">&mdash;</span>
                        ) : (
                          <span className="flex flex-wrap items-center gap-2">
                            <Identifier value={entry.receiptSpanId} kind="spanId" size="sm" tone="muted" />
                            {href === undefined ? null : <ActionLink href={href}>{copy.receipt}</ActionLink>}
                          </span>
                        )}
                      </td>
                      {officer ? (
                        <td className="px-4 py-3">
                          {entry.current === true || rollbackHrefs[entry.generation] === undefined ? null : (
                            <ActionLink href={rollbackHrefs[entry.generation] as string}>{copy.rollback}</ActionLink>
                          )}
                        </td>
                      ) : null}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="grid grid-cols-2 gap-5 *:min-w-0">
            <div className="rounded-xl border border-border bg-surface-1 p-4">
              <p className="text-eyebrow font-semibold uppercase text-faint-foreground">{copy.chain}</p>
              <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{copy.chainNote}</p>
            </div>
            {/* The two lifetimes on this table, which are not the same: the record
                in the hash column survives every restart and the receipt the span
                column names is in the published ledger until the next one
                (ADR-010 §5, amended on SUP-1380). A reader who took a span id away
                and could not resolve it later would otherwise read that as a
                change that was never recorded. */}
            <div className="rounded-xl border border-border bg-surface-1 p-4">
              <p className="text-eyebrow font-semibold uppercase text-faint-foreground">{copy.receiptLifetime}</p>
              <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{copy.receiptLifetimeNote}</p>
            </div>
            {officer ? (
              <div className="rounded-xl border border-border bg-surface-1 p-4">
                <p className="text-eyebrow font-semibold uppercase text-faint-foreground">{copy.rollback}</p>
                <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{copy.rollbackNote}</p>
              </div>
            ) : null}
          </div>
        </>
      )}
    </ConsoleMain>
  );
}
