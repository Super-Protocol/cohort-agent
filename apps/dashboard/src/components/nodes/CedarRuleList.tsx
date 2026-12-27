import { Identifier } from '@/components/primitives/Identifier';
import { copy } from '@/copy/dashboard';
import { cn } from '@/lib/cn';
import type { CedarRule } from '@/lib/session';

/**
 * The boundary as the privacy officer wrote it: three lines on the Clinic card,
 * readable without a developer. `permit` and `forbid` are set apart by a leading
 * mark and by weight, not by colour alone — the outcome colours are reserved for
 * outcomes, and a rule is not a decision.
 */
export function CedarRuleList({
  rules,
  approvedBy,
  policyHash,
  className,
}: {
  rules: CedarRule[];
  approvedBy?: string;
  policyHash?: string;
  className?: string;
}) {
  if (rules.length === 0) {
    return (
      <div className={cn('rounded-md border border-dashed border-border-strong p-4', className)}>
        <p className="text-sm font-medium text-foreground">{copy.node.noPolicy}</p>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{copy.node.noPolicyHint}</p>
      </div>
    );
  }

  return (
    <div className={cn('flex flex-col gap-3', className)}>
      <ul className="flex flex-col gap-2">
        {rules.map((rule) => (
          <li key={rule.id} className="flex items-start gap-2.5">
            <span
              aria-hidden="true"
              className={cn(
                'mt-[0.3rem] w-4 shrink-0 text-center font-mono text-xs',
                rule.effect === 'permit' ? 'text-muted-foreground' : 'text-foreground',
              )}
            >
              {rule.effect === 'permit' ? '+' : '–'}
            </span>
            <span className="min-w-0 flex-1">
              <span
                className={cn(
                  'block text-sm leading-snug text-balance',
                  rule.effect === 'forbid' ? 'font-medium text-foreground' : 'text-foreground',
                )}
              >
                {rule.text}
              </span>
              <span className="mt-0.5 block font-mono text-xs break-all text-faint-foreground">{rule.id}</span>
            </span>
          </li>
        ))}
      </ul>

      {approvedBy || policyHash ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border pt-3">
          {approvedBy ? (
            <span className="text-xs text-muted-foreground">
              {copy.node.approvedBy}
              {': '}
              <span className="text-foreground">{approvedBy}</span>
            </span>
          ) : null}
          {policyHash ? (
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
              {copy.node.policyHashLabel}
              <Identifier value={policyHash} kind="policyHash" tone="muted" size="sm" className="px-0" />
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
