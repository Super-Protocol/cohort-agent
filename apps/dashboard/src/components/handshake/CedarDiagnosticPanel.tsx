import { Eyebrow } from '@/components/primitives/Panel';
import { copy } from '@/copy/dashboard';
import { cn } from '@/lib/cn';
import type { CedarDiagnostic } from '@/lib/session';

/**
 * The DECLINED detail: the engine's own answer, not our paraphrase of it. The
 * reason string and the policy ids come straight out of `cedar.diagnostics`, which
 * is what makes this line checkable — `verify` replays the same evaluation.
 *
 * Per ADR-008 this proves there was no intersection for *this* request. It does
 * not say the peer's policy is stricter in general, and the wording never does.
 */
export function CedarDiagnosticPanel({ diagnostic, className }: { diagnostic: CedarDiagnostic; className?: string }) {
  return (
    <div className={cn('flex flex-col gap-3 rounded-md border border-declined-border bg-surface-1 p-4', className)}>
      <div className="flex flex-col gap-1">
        <Eyebrow>{copy.outcome.declined.engineLabel}</Eyebrow>
        <p className="font-mono text-base leading-snug break-words text-declined">{`Cedar: ${diagnostic.reason}`}</p>
      </div>

      {diagnostic.policyIds.length > 0 ? (
        <ul className="flex flex-wrap gap-1.5">
          {diagnostic.policyIds.map((id) => (
            <li key={id} className="rounded-sm bg-surface-2 px-1.5 py-0.5 font-mono text-xs break-all text-foreground">
              {id}
            </li>
          ))}
        </ul>
      ) : null}

      {diagnostic.counterProposal ? (
        <div className="flex flex-col gap-1 border-t border-border pt-3">
          <Eyebrow>{copy.outcome.declined.counterLabel}</Eyebrow>
          <p className="font-mono text-sm break-words text-foreground">
            {`${diagnostic.counterProposal.field}: ${diagnostic.counterProposal.from} → ${diagnostic.counterProposal.to}`}
          </p>
          <p className="text-xs leading-relaxed text-pretty text-muted-foreground">
            {copy.outcome.declined.counterHint}
          </p>
          <p className="font-mono text-xs break-words text-foreground">{diagnostic.counterProposal.refusedBy}</p>
        </div>
      ) : null}

      <p className="font-mono text-xs text-faint-foreground">{diagnostic.engineVersion}</p>
    </div>
  );
}
