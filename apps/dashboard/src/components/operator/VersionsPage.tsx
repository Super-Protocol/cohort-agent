import { Identifier } from '@/components/primitives/Identifier';
import { operator } from '@/copy/operator';
import type { BoundaryVersion, Identity } from '@/lib/operator';
import { may } from '@/lib/operator';
import { Action, ActionLink } from './Action';
import { ConsoleMain, PageHead } from './ConsoleShell';
import { StandardChip } from './StandardChip';

/**
 * Every version of the boundary this node has served.
 *
 * It is the other half of "applied, not proposed": a console that can change the
 * rule has to be a console that shows every change it made, or the change it made
 * is only knowable by reading receipts.
 *
 * **Append-only, and the page says so.** Rolling back is applying an earlier
 * sentence again — a new version, a new signature, a new receipt. A row that
 * disappeared when somebody undid it would be a history that cannot be audited,
 * which is the one thing this table is for.
 */
export function VersionsPage({
  identity,
  versions,
  receiptHrefs = {},
}: {
  identity: Identity;
  versions: readonly BoundaryVersion[];
  /** Where each version's receipt opens, by receipt id. */
  receiptHrefs?: Readonly<Record<string, string | undefined>>;
}) {
  const officer = may(identity.role, 'boundary');

  return (
    <ConsoleMain>
      <PageHead title={operator.versions.title} lede={operator.versions.lede} />

      {versions.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border-strong bg-surface-2 p-8 text-center">
          <p className="text-base font-semibold">{operator.versions.empty}</p>
          <p className="mx-auto mt-2 max-w-96 text-sm text-muted-foreground">{operator.versions.emptyNote}</p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-border bg-surface-1">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="bg-surface-2 text-eyebrow uppercase text-faint-foreground">
                <th className="px-4 py-3 text-left font-semibold">{operator.versions.columns.version}</th>
                <th className="px-4 py-3 text-left font-semibold">{operator.versions.columns.change}</th>
                <th className="px-4 py-3 text-left font-semibold">{operator.versions.columns.hash}</th>
                <th className="px-4 py-3 text-left font-semibold">{operator.versions.columns.who}</th>
                <th className="px-4 py-3 text-left font-semibold">{operator.versions.columns.when}</th>
                <th className="px-4 py-3 text-left font-semibold">
                  <span className="flex items-center gap-2">
                    {operator.versions.columns.receipt}
                    {/* A receipt is an OpenTelemetry span with a signature over
                        it; this column is where a reader meets one. */}
                    <StandardChip id="otel" />
                  </span>
                </th>
              </tr>
            </thead>
            <tbody>
              {versions.map((version) => {
                const href = version.receiptId === undefined ? undefined : receiptHrefs[version.receiptId];
                return (
                  <tr key={version.version} className="border-t border-border align-top">
                    <th scope="row" className="px-4 py-3 text-left font-medium whitespace-nowrap">
                      {version.version}
                      {version.current ? (
                        <span className="ml-2 inline-flex h-5 items-center rounded-full border border-admitted-border bg-admitted-surface px-2 text-xs font-semibold text-admitted">
                          {operator.versions.current}
                        </span>
                      ) : null}
                    </th>
                    <td className="max-w-[28rem] px-4 py-3 text-muted-foreground">{version.change}</td>
                    {/* The line ADR-010 §2.6 fixes: what moved, and the hash it
                        moved from, to the hash it moved to. A single hash in this
                        column would be the one fact a reader of a history does not
                        need — they can see the current hash on the boundary page. */}
                    <td className="px-4 py-3">
                      <span className="flex flex-wrap items-center gap-1.5">
                        {version.previousHash === undefined ? null : (
                          <>
                            <Identifier value={version.previousHash} kind="policyHash" size="sm" tone="muted" />
                            <span aria-hidden="true" className="text-faint-foreground">
                              &rarr;
                            </span>
                          </>
                        )}
                        <Identifier value={version.hash} kind="policyHash" size="sm" tone="neutral" />
                      </span>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">{version.who}</td>
                    <td className="px-4 py-3 whitespace-nowrap text-muted-foreground">{version.when}</td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        {href === undefined ? (
                          <span className="text-muted-foreground">&mdash;</span>
                        ) : (
                          <ActionLink href={href}>{operator.versions.diff}</ActionLink>
                        )}
                        {officer && !version.current ? <Action>{operator.versions.rollback}</Action> : null}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </ConsoleMain>
  );
}
