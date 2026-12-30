import { cva } from 'class-variance-authority';
import { Identifier } from '@/components/primitives/Identifier';
import { product } from '@/copy/product';
import { cn } from '@/lib/cn';

export type Verdict = 'VERIFIED' | 'INCOMPLETE' | 'NOT VERIFIED';

/**
 * What `verify` concluded, in the CLI's own three words.
 *
 * The three are never conflated and never softened: INCOMPLETE means a claim
 * could not be checked either way, which is not a failure and not a pass. Each
 * carries its own sentence and its own tone, and the tone is never the only
 * signal — the word itself is the headline.
 */
const banner = cva('flex items-center gap-5 rounded-xl border p-5', {
  variants: {
    verdict: {
      VERIFIED: 'border-admitted-border bg-admitted-surface',
      INCOMPLETE: 'border-declined-border bg-declined-surface',
      'NOT VERIFIED': 'border-blocked-border bg-blocked-surface',
    },
  },
  defaultVariants: { verdict: 'VERIFIED' },
});

const seal = cva('flex size-13 shrink-0 items-center justify-center rounded-xl text-primary-foreground', {
  variants: {
    verdict: { VERIFIED: 'bg-admitted', INCOMPLETE: 'bg-declined', 'NOT VERIFIED': 'bg-blocked' },
  },
  defaultVariants: { verdict: 'VERIFIED' },
});

const WORD: Record<Verdict, string> = {
  VERIFIED: product.receipts.verdict.verified,
  INCOMPLETE: product.receipts.verdict.incomplete,
  'NOT VERIFIED': product.receipts.verdict.notVerified,
};

const NOTE: Record<Verdict, string> = {
  VERIFIED: product.receipts.verdict.verifiedNote,
  INCOMPLETE: product.receipts.verdict.incompleteNote,
  'NOT VERIFIED': product.receipts.verdict.notVerifiedNote,
};

export function VerifyVerdict({
  verdict,
  anchor,
  anchorNote,
  className,
}: {
  verdict: Verdict;
  /**
   * The trust anchor the run was checked against — a **directory**, as
   * `--trust <dir>` was given it and as `VerifyReport.trustAnchor` carries it.
   * Rendered as a path, never as a digest: the head of this value says whose
   * machine the run happened on and the tail names the anchor (SUP-1336).
   */
  anchor: string;
  anchorNote: string;
  className?: string;
}) {
  return (
    <section className={cn(banner({ verdict }), className)}>
      <span className={seal({ verdict })} aria-hidden="true">
        <Glyph verdict={verdict} />
      </span>
      <div className="min-w-0 flex-1">
        <h1
          className={cn(
            'text-[1.75rem] leading-tight font-semibold tracking-tight',
            verdict === 'VERIFIED' && 'text-admitted',
            verdict === 'INCOMPLETE' && 'text-declined',
            verdict === 'NOT VERIFIED' && 'text-blocked',
          )}
        >
          {WORD[verdict]}
        </h1>
        <p className="mt-1.5 max-w-[86ch] text-base text-muted-foreground">{NOTE[verdict]}</p>
      </div>
      <div className="grid shrink-0 justify-items-end gap-1.5 text-right">
        {/* `muted` rather than `faint` on purpose: these three sit on an outcome
            surface, where the faint token is below 4.5:1 (design check). */}
        <span className="text-eyebrow font-semibold uppercase text-muted-foreground">
          {product.receipts.verdict.checkedAgainst}
        </span>
        <Identifier value={anchor} kind="path" size="sm" />
        <span className="text-xs text-muted-foreground">{anchorNote}</span>
      </div>
    </section>
  );
}

function Glyph({ verdict }: { verdict: Verdict }) {
  if (verdict === 'VERIFIED') {
    return (
      <svg width="24" height="24" viewBox="0 0 16 16" aria-hidden="true">
        <path
          d="M3.2 8.4 6.3 11.5 12.8 4.8"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (verdict === 'INCOMPLETE') {
    return (
      <svg width="24" height="24" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M4 8h8" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg width="24" height="24" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}
