import { Identifier } from '@/components/primitives/Identifier';
import { product } from '@/copy/product';
import { cn } from '@/lib/cn';
import type { BoundarySlot } from '@/lib/room';
import type { NodeSummary, PeerHandshake } from '@/lib/session';
import { BoundarySentence } from './BoundarySentence';
import { PeerTable } from './PeerTable';
import { PolicySource } from './PolicySource';

/**
 * The screen an organization's own people live in.
 *
 * It answers one question — *what may our agent do, and with whom* — and the
 * boundary page answers it twice over: once as a sentence anybody can read, once
 * as the signed Cedar beside it. The two halves are the whole design; everything
 * else on the page exists to say who approved the sentence and when.
 */
export function OrganizationConsole({
  organization,
  slots,
  source,
  peers,
  requests,
  className,
}: {
  organization: NodeSummary;
  slots: readonly BoundarySlot[];
  source: string;
  peers: readonly PeerHandshake[];
  requests: Record<string, string>;
  className?: string;
}) {
  return (
    <div className={cn('flex h-full min-h-0 flex-col bg-background', className)}>
      <header className="flex h-18 shrink-0 items-center gap-6 border-b border-border bg-surface-1 px-7">
        <span className="text-base font-semibold">{product.app.name}</span>
        <span className="min-w-0 border-l border-border pl-6">
          <span className="block truncate text-base font-semibold">{organization.name}</span>
          <span className="block truncate text-xs text-muted-foreground">{product.console.title}</span>
        </span>
        <div className="ml-auto flex items-center gap-3">
          <span className="flex h-7 items-center rounded-full border border-synthetic-border bg-synthetic-surface px-2.5 text-xs font-medium text-synthetic">
            {product.app.syntheticBadge}
          </span>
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
        </div>
      </header>

      <div className="grid min-h-0 flex-1 grid-cols-[16rem_minmax(0,1fr)]">
        <Nav organization={organization} />
        <div className="grid min-h-0 grid-cols-[minmax(0,1fr)_32rem]">
          <main className="flex min-h-0 flex-col gap-6 overflow-y-auto p-8">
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

            <BoundarySentence slots={slots} />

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
                  {organization.policyHash ? <Identifier value={organization.policyHash} kind="policyHash" /> : null}
                </p>
                <p className="mt-1.5 text-sm text-muted-foreground">{product.console.meaningHashNote}</p>
              </div>
            </div>

            <PeerTable peers={peers} requests={requests} />
          </main>

          <aside className="flex min-h-0 flex-col gap-4 border-l border-border bg-surface-1 p-6">
            <PolicySource source={source} className="min-h-0 flex-1" />
            <div className="shrink-0 rounded-xl border border-border bg-surface-1 p-4">
              <p className="text-eyebrow font-semibold uppercase text-faint-foreground">
                {product.console.changedTitle}
              </p>
              <p className="mt-2 text-sm text-muted-foreground">{product.console.changedNote}</p>
            </div>
            <button
              type="button"
              className="flex h-9 shrink-0 items-center justify-center rounded-[0.5625rem] border border-border-strong bg-surface-1 px-3.5 text-sm font-semibold"
            >
              {product.console.downloadSet}
            </button>
          </aside>
        </div>
      </div>
    </div>
  );
}

function Nav({ organization }: { organization: NodeSummary }) {
  const groups = [
    {
      label: product.console.nav.organization,
      items: [
        product.console.nav.overview,
        product.console.nav.boundary,
        product.console.nav.versions,
        product.console.nav.peers,
      ],
    },
    {
      label: product.console.nav.activity,
      items: [product.console.nav.sessions, product.console.nav.receipts, product.console.nav.passports],
    },
  ];
  return (
    <nav className="flex min-h-0 flex-col gap-1 border-r border-border bg-surface-1 p-3">
      {groups.map((group) => (
        <div key={group.label} className="contents">
          <p className="px-3 pt-4 pb-1.5 text-eyebrow font-semibold uppercase text-faint-foreground">{group.label}</p>
          {group.items.map((item) => (
            <span
              key={item}
              aria-current={item === product.console.nav.boundary ? 'page' : undefined}
              className={cn(
                'flex h-9.5 items-center rounded-[0.5625rem] px-3 text-sm',
                item === product.console.nav.boundary
                  ? 'bg-surface-3 font-semibold text-foreground'
                  : 'font-medium text-muted-foreground',
              )}
            >
              {item}
            </span>
          ))}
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
