import { Identifier } from '@/components/primitives/Identifier';
import { operator } from '@/copy/operator';
import { product } from '@/copy/product';
import { cn } from '@/lib/cn';
import type { StandardFact } from '@/lib/operator';
import { STANDARD_ORDER } from '@/lib/operator';
import { ActionLink } from './Action';
import { ConsoleMain, PageHead } from './ConsoleShell';
import { Pending } from './Pending';

/**
 * The page a person lands on, and the one canonical place the standards live.
 *
 * Denis asked (2026-12-31) that the standards the product is built on be
 * visible; the CTO fixed the shape: this table, plus a chip where each standard
 * acts, and nothing else. So the table is the *explanation* and the chips are
 * the *sightings* — a reader who meets `Cedar` beside the boundary and wants to
 * know what that means has exactly one place to go, and it is one click away in
 * the nav rather than a tooltip they have to discover.
 *
 * ## Every row is a fact, or it is nothing
 *
 * A row says what the standard does *here* and what this node is running — the
 * library version, the identifier, the hash (`GET /internal/console/facts`,
 * ADR-010 §9). Where the node serves `null` — a laboratory with no model has no
 * guardrails — the row says "not in this deployment" and shows no version,
 * because a standards table that listed a library this Pod does not contain
 * would be marketing on an evidence screen.
 *
 * Nothing in the table is hard-coded in the UI except the English: the names,
 * the one-line "what it does here", and the column headings. Every value comes
 * from the node.
 */
export function OverviewPage({
  facts,
  deployment,
  evidenceDigest,
  loading = false,
}: {
  facts: readonly StandardFact[];
  /** The three numbers the page opens with, as the node serves them. */
  deployment?: { boundaryVersion: string; peers: string; sessions: string };
  evidenceDigest?: string;
  loading?: boolean;
}) {
  const byId = new Map(facts.map((fact) => [fact.id, fact]));

  return (
    <ConsoleMain>
      <PageHead title={operator.overview.title} lede={operator.overview.lede} />

      {deployment === undefined ? null : (
        <dl className="grid grid-cols-4 gap-5 *:min-w-0">
          <Figure label={operator.overview.boundaryVersion} value={deployment.boundaryVersion} />
          <Figure label={operator.overview.peers} value={deployment.peers} />
          <Figure label={operator.overview.sessions} value={deployment.sessions} />
          <div className="rounded-xl border border-border bg-surface-1 p-4">
            <dt className="text-eyebrow font-semibold uppercase text-faint-foreground">{operator.overview.evidence}</dt>
            <dd className="mt-2">
              {evidenceDigest === undefined ? (
                <span className="text-muted-foreground">&mdash;</span>
              ) : (
                <Identifier value={evidenceDigest} kind="digest" size="sm" />
              )}
            </dd>
            <dd className="mt-1.5 text-sm text-muted-foreground">{product.console.deploymentRunning}</dd>
          </div>
        </dl>
      )}

      <section className="grid gap-2" aria-label={operator.standards.title}>
        <div>
          <h2 className="text-xl leading-tight font-semibold">{operator.standards.title}</h2>
          <p className="mt-1.5 max-w-[80ch] text-sm text-muted-foreground">{operator.standards.lede}</p>
        </div>

        {loading ? (
          <Pending label={operator.loading.facts} lines={4} className="mt-2" />
        ) : (
          <div className="overflow-hidden rounded-xl border border-border bg-surface-1">
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="bg-surface-2 text-eyebrow uppercase text-faint-foreground">
                  <th className="w-44 px-4 py-3 text-left font-semibold">{operator.standards.columns.standard}</th>
                  <th className="px-4 py-3 text-left font-semibold">{operator.standards.columns.does}</th>
                  <th className="px-4 py-3 text-left font-semibold">{operator.standards.columns.fact}</th>
                  <th className="w-40 px-4 py-3 text-left font-semibold">{operator.standards.columns.where}</th>
                </tr>
              </thead>
              <tbody>
                {STANDARD_ORDER.map((id) => {
                  const fact = byId.get(id);
                  const label = operator.standards.labels[id] ?? id;
                  return (
                    <tr key={id} className="border-t border-border align-top">
                      <th scope="row" className="px-4 py-3 text-left font-semibold whitespace-nowrap">
                        {label}
                      </th>
                      <td className="max-w-[40ch] px-4 py-3 text-muted-foreground">{operator.standards.does[id]}</td>
                      <td className="px-4 py-3">
                        {fact?.facts == null ? (
                          <span className="flex flex-col gap-1">
                            <span className="font-medium text-muted-foreground">{operator.standards.unavailable}</span>
                            <span className="text-xs text-faint-foreground">{operator.standards.unavailableNote}</span>
                          </span>
                        ) : (
                          <ul className="grid gap-1">
                            {fact.facts.map((value) => (
                              <li key={value} className="font-mono text-xs break-all">
                                {value}
                              </li>
                            ))}
                          </ul>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        {/* The link is named after the screen, not after the
                            standard: the standard's name is already the first
                            column of the same row. */}
                        {fact?.href === undefined || fact.where === undefined ? (
                          <span className="text-muted-foreground">&mdash;</span>
                        ) : (
                          <ActionLink href={fact.href}>{operator.nav[fact.where]}</ActionLink>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </ConsoleMain>
  );
}

function Figure({ label, value, className }: { label: string; value: string; className?: string }) {
  return (
    <div className={cn('rounded-xl border border-border bg-surface-1 p-4', className)}>
      <dt className="text-eyebrow font-semibold uppercase text-faint-foreground">{label}</dt>
      <dd className="mt-2 text-2xl font-semibold tabular-nums">{value}</dd>
    </div>
  );
}
