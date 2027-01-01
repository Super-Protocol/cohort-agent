import { Identifier } from '@/components/primitives/Identifier';
import { operator } from '@/copy/operator';
import { product } from '@/copy/product';
import { cn } from '@/lib/cn';
import type { Identity, StandardFact } from '@/lib/operator';
import { ActionLink } from './Action';
import { ConsoleMain, PageHead } from './ConsoleShell';
import { Pending } from './Pending';
import { SessionBanner } from './SignedInAs';

/**
 * The page a person lands on, and the one canonical place the standards live.
 *
 * Denis asked (2026-12-31) that the standards this product is built on be
 * visible in it, "but reasonably"; the CTO fixed what reasonably means — one
 * table, a chip where each standard acts, and nothing else. The chips are the
 * sightings; this is the explanation. A reader who meets `Cedar` beside the rule
 * this node’s engine evaluates and wants to know what that means has exactly one
 * place to go, and it is one click away in the nav rather than a tooltip they
 * have to discover.
 *
 * ## Every row is a fact, or it is nothing
 *
 * A row says what the standard does *here* and what this node is running of it —
 * the library version, the identifier, the hash (`GET /internal/console/facts`,
 * ADR-010 §9). Where the node serves `null` — a laboratory whose pack names no
 * model has no guardrails — the row says "not in this deployment" and shows no
 * version. A standards table that listed a library this Pod does not contain
 * would be marketing on an evidence screen, which is the one thing this product
 * cannot afford to put on one.
 *
 * The only English in the table is the heading, the column names and the
 * standard's own sentence (`operator.standards[id].what`, the same sentence the
 * chip carries for a screen reader). Every value comes from the node, and
 * `SUP-1387` builds the endpoint behind it against this shape.
 */
export function OverviewPage({
  identity,
  facts,
  deployment,
  evidenceDigest,
  loading = false,
}: {
  identity: Identity;
  facts: readonly StandardFact[];
  /**
   * The figures the page opens with, as the node serves them — **each one
   * separately**, because each has its own endpoint and its own absence.
   *
   * A figure is drawn only where there is something true to put in it: this page
   * opened with none of them for that reason, and `Sessions recorded` is the
   * first to be filled now that the node holds a row per session rather than one
   * (ADR-010 §5.1, SUP-1420). A `0` under a label the node serves no count for
   * would be a claim; an absent card is the absence (SUP-1344).
   */
  deployment?: { generation?: string; peers?: string; sessions?: string };
  evidenceDigest?: string;
  /** The node has not answered yet. */
  loading?: boolean;
}) {
  const copy = operator.overview;

  return (
    <ConsoleMain>
      <SessionBanner identity={identity} />
      <PageHead title={copy.title} lede={copy.lede} />

      {deployment === undefined ? null : (
        /* Four columns at this width whatever is in them, so the cards stay the
           size the rest of the console's cards are: a row of one figure stretched
           across the page would read as the page's subject rather than as one
           count at the top of it. */
        <dl className="grid grid-cols-4 gap-5 *:min-w-0">
          {deployment.generation === undefined ? null : (
            <Figure label={copy.generation} value={deployment.generation} />
          )}
          {deployment.peers === undefined ? null : <Figure label={copy.peers} value={deployment.peers} />}
          {deployment.sessions === undefined ? null : <Figure label={copy.sessions} value={deployment.sessions} />}
          <div className="rounded-xl border border-border bg-surface-1 p-4">
            <dt className="text-eyebrow font-semibold uppercase text-faint-foreground">{copy.evidence}</dt>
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

      <section className="grid gap-2" aria-label={copy.standardsTitle}>
        <div>
          <h2 className="text-xl leading-tight font-semibold">{copy.standardsTitle}</h2>
          <p className="mt-1.5 max-w-[80ch] text-sm text-muted-foreground">{copy.standardsLede}</p>
        </div>

        {loading ? (
          <Pending label={operator.loading.facts} lines={4} className="mt-2" />
        ) : (
          <div className="overflow-hidden rounded-xl border border-border bg-surface-1">
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="bg-surface-2 text-eyebrow uppercase text-faint-foreground">
                  <th className="w-40 px-4 py-3 text-left font-semibold">{copy.columns.standard}</th>
                  <th className="px-4 py-3 text-left font-semibold">{copy.columns.what}</th>
                  <th className="px-4 py-3 text-left font-semibold">{copy.columns.fact}</th>
                  <th className="w-40 px-4 py-3 text-left font-semibold">{copy.columns.where}</th>
                </tr>
              </thead>
              <tbody>
                {facts.map((fact) => {
                  const standard = operator.standards[fact.id];
                  return (
                    <tr key={fact.id} className="border-t border-border align-top">
                      <th scope="row" className="px-4 py-3 text-left font-semibold whitespace-nowrap">
                        {standard.label}
                      </th>
                      {/* The standard's own sentence, which is the one the chip
                          carries for a screen reader: one wording, two places. */}
                      <td className="max-w-[44ch] px-4 py-3 text-muted-foreground">{standard.what}</td>
                      <td className="px-4 py-3">
                        {fact.facts === null ? (
                          <span className="flex flex-col gap-1">
                            <span className="font-medium text-muted-foreground">{copy.unavailable}</span>
                            <span className="text-xs text-faint-foreground">{copy.unavailableNote}</span>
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
                        {/* Named after the screen, not after the standard: the
                            standard's name is already this row's first column. */}
                        {fact.href === undefined || fact.where === undefined ? (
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
