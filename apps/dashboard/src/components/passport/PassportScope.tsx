import { StandardChip } from '@/components/operator/StandardChip';
import { Identifier } from '@/components/primitives/Identifier';
import { Eyebrow, Panel, PanelSubtitle } from '@/components/primitives/Panel';
import { copy } from '@/copy/dashboard';
import { cn } from '@/lib/cn';
import { formatSpiffeId } from '@/lib/identifiers';
import type { PassportScopeState } from '@/lib/session';

function Bound({
  label,
  value,
  parentValue,
  direction,
}: {
  label: string;
  value: number;
  parentValue?: number;
  direction: 'up' | 'down';
}) {
  const narrowed = parentValue !== undefined && parentValue !== value;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Eyebrow>{label}</Eyebrow>
      <span className="flex items-baseline gap-2 font-mono text-sm">
        {narrowed ? (
          <>
            <span className="text-faint-foreground line-through">{parentValue}</span>
            <span aria-hidden="true" className="text-muted-foreground">
              {direction === 'up' ? '↑' : '↓'}
            </span>
          </>
        ) : null}
        <span className="text-foreground">{value}</span>
      </span>
    </div>
  );
}

/**
 * The passport as a narrowing, shown as a narrowing: the parent's value struck
 * through, an arrow in the only direction the rule allows, the child's value. A
 * claim that rights can only shrink is worth more when the previous value is on
 * screen next to the current one.
 */
export function PassportScope({ state, className }: { state: PassportScopeState; className?: string }) {
  const parent = state.parentScope;
  const droppedClasses = parent ? parent.attributeClasses.filter((c) => !state.scope.attributeClasses.includes(c)) : [];

  return (
    <Panel className={cn('@container flex min-w-0 flex-col gap-5', className)} aria-labelledby="passport-title">
      <div className="flex flex-col gap-1">
        {/* SPIFFE acts here and nowhere else on this surface: `iss`, `sub` and
            `aud` below are workload identities, and the narrowing underneath is
            what a passport does with them. The chip sits on the eyebrow rather
            than on the panel's heading — it is the last thing on this card a
            reader should notice (`StandardChip`). */}
        <div className="flex min-w-0 items-center gap-2">
          <Eyebrow>{copy.passport.title}</Eyebrow>
          <StandardChip id="spiffe" />
        </div>
        <h2 id="passport-title" className="sr-only">
          {copy.passport.title}
        </h2>
        <PanelSubtitle>{copy.passport.subtitle}</PanelSubtitle>
      </div>

      <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
        <dt className="text-muted-foreground">{copy.passport.depthLabel}</dt>
        <dd className="font-mono text-foreground">{`${state.depth} / ${state.maxDepth}`}</dd>
        <dt className="text-muted-foreground">iss</dt>
        <dd className="min-w-0 truncate font-mono text-xs text-foreground" title={state.issuer}>
          {formatSpiffeId(state.issuer)}
        </dd>
        <dt className="text-muted-foreground">aud</dt>
        <dd className="min-w-0 truncate font-mono text-xs text-foreground" title={state.audience}>
          {formatSpiffeId(state.audience)}
        </dd>
        <dt className="text-muted-foreground">jti</dt>
        <dd className="min-w-0">
          <Identifier value={state.jti} kind="jti" tone="muted" size="sm" className="px-0" />
        </dd>
        <dt className="text-muted-foreground">{copy.passport.expiresLabel}</dt>
        <dd className="font-mono text-xs text-foreground">{state.expiresAt}</dd>
      </dl>

      <div className="grid grid-cols-2 gap-4 border-t border-border pt-4 @xl:grid-cols-3">
        <Bound label={copy.passport.kFloor} value={state.scope.kMin} parentValue={parent?.kMin} direction="up" />
        <Bound label={copy.passport.kCeiling} value={state.scope.kMax} parentValue={parent?.kMax} direction="down" />
        <div className="col-span-2 flex min-w-0 flex-col gap-1 @xl:col-span-1">
          <Eyebrow>{copy.passport.classes}</Eyebrow>
          <ul className="flex flex-wrap gap-1">
            {state.scope.attributeClasses.map((c) => (
              <li key={c} className="rounded-sm bg-surface-2 px-1.5 py-0.5 font-mono text-xs break-all text-foreground">
                {c}
              </li>
            ))}
            {droppedClasses.map((c) => (
              <li
                key={c}
                className="rounded-sm px-1.5 py-0.5 font-mono text-xs break-all text-faint-foreground line-through"
              >
                {c}
              </li>
            ))}
          </ul>
        </div>
      </div>
    </Panel>
  );
}
