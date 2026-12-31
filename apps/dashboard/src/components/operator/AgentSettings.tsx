import { Identifier } from '@/components/primitives/Identifier';
import { operator } from '@/copy/operator';
import { cn } from '@/lib/cn';
import { type Identity, may, type AgentSettings as Settings } from '@/lib/operator';
import { Action, RoleNote } from './Action';
import { ConsoleMain, PageHead } from './ConsoleShell';
import { SessionBanner } from './SignedInAs';

/**
 * The agent's own settings — one card, two owners.
 *
 * ADR-010 §5.2 splits them and the split is the design: **the endpoint the agent
 * calls is a trust decision** (it has a pinned root and an approved digest, and
 * changing it changes what the node will talk to), so it is an officer's; **what
 * it samples with** is an operator's. A screen that drew them as one block of
 * fields with one Save button would hide the only thing about them worth knowing.
 *
 * So they are two sections, each with the control the reader's own role allows
 * and, where it does not, the sentence that says whose it is. An operator sees
 * the endpoint — reading it is their job — and sees no field for it.
 *
 * ## The credential
 *
 * Set, or not set. Never its value, at any role, in any state. It lives with the
 * organization's other credentials inside the perimeter and is in no receipt, and
 * a console that could reveal it would make "inside the perimeter" a figure of
 * speech.
 */
export function AgentSettingsPage({
  identity,
  settings,
  className,
}: {
  identity: Identity;
  settings: Settings;
  className?: string;
}) {
  const copy = operator.sessions;
  const officer = may(identity.role, 'model.endpoint');
  const operatorMay = may(identity.role, 'model.sampling');

  return (
    <ConsoleMain className={className}>
      <SessionBanner identity={identity} />
      <PageHead title={copy.agentTitle} lede={copy.agentNote} />

      <section className="rounded-xl border border-border bg-surface-1 p-6" aria-label={copy.endpoint}>
        <h2 className="text-xl leading-tight font-semibold">{copy.endpoint}</h2>
        <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.endpointNote}</p>

        <dl className="mt-5 grid grid-cols-2 gap-5 *:min-w-0">
          <Field label={copy.endpoint}>
            <span className="font-mono text-sm break-all">{settings.endpoint}</span>
          </Field>
          <Field label={copy.endpointVersion}>
            <Identifier value={settings.endpointDigest} kind="digest" size="sm" />
          </Field>
          <Field label={copy.model}>
            <span className="font-mono text-sm">{settings.model}</span>
          </Field>
          <Field label={copy.apiKey}>
            <span className="flex flex-wrap items-center gap-2">
              <span
                className={cn(
                  'inline-flex h-6 items-center rounded-full border px-2 text-xs font-semibold',
                  settings.apiKeySet
                    ? 'border-border-strong bg-surface-2 text-foreground'
                    : 'border-dashed border-border-strong bg-surface-2 text-muted-foreground',
                )}
              >
                {settings.apiKeySet ? copy.apiKeySet : copy.apiKeyUnset}
              </span>
            </span>
            <span className="mt-1.5 block max-w-[60ch] text-sm leading-relaxed text-muted-foreground">
              {copy.apiKeyNote}
            </span>
          </Field>
        </dl>

        {officer ? (
          <Action tone="signing" className="mt-5">
            {copy.saveEndpoint}
          </Action>
        ) : (
          <RoleNote className="mt-5" note={copy.endpointRole} role={identity.role} />
        )}
      </section>

      <section className="rounded-xl border border-border bg-surface-1 p-6" aria-label={copy.sampling}>
        <h2 className="text-xl leading-tight font-semibold">{copy.sampling}</h2>
        <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.samplingNote}</p>

        <div className="mt-5 grid grid-cols-3 gap-5 *:min-w-0">
          {(
            [
              ['temperature', copy.temperature, settings.temperature],
              ['top-p', copy.topP, settings.topP],
              ['seed', copy.seed, settings.seed],
            ] as const
          ).map(([id, label, value]) => (
            <div key={id}>
              <label className="text-eyebrow font-semibold uppercase text-faint-foreground" htmlFor={`sampling-${id}`}>
                {label}
              </label>
              <input
                id={`sampling-${id}`}
                type="text"
                inputMode="decimal"
                defaultValue={value}
                readOnly={!operatorMay}
                className={cn(
                  'mt-2 block h-9 w-full rounded-[0.5625rem] border border-border px-3 font-mono text-sm tabular-nums text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                  operatorMay ? 'bg-surface-2' : 'bg-surface-1 text-muted-foreground',
                )}
              />
            </div>
          ))}
        </div>

        {operatorMay ? (
          <Action tone="signing" className="mt-5">
            {copy.saveSampling}
          </Action>
        ) : (
          <RoleNote className="mt-5" note={copy.samplingRole} role={identity.role} />
        )}
      </section>
    </ConsoleMain>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-eyebrow font-semibold uppercase text-faint-foreground">{label}</dt>
      <dd className="mt-1.5 min-w-0 text-sm">{children}</dd>
    </div>
  );
}
