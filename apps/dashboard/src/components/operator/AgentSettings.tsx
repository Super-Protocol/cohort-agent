import { operator } from '@/copy/operator';
import {
  type EditableBy,
  type EndpointSettings,
  type Identity,
  mayChange,
  type SamplingSettings,
  type AgentSettings as Settings,
} from '@/lib/operator';
import { ConsoleMain, PageHead } from './ConsoleShell';
import { Field, ReadOnlyDeployment, type SectionState, SettingsControl, sectionProps } from './SettingsControl';
import { SessionBanner } from './SignedInAs';

/**
 * The agent's own settings — one page, two owners.
 *
 * ADR-010 §5.2 splits them and the split is the design: **the endpoint the agent
 * calls is a trust decision** — it is verified over a pinned channel against the
 * roots the officer pinned and the digests the pack approves, so moving it
 * changes what the node will talk to — and **what it samples with** is an
 * operator's. A screen that drew them as one block of fields with one Apply
 * would hide the only thing about them worth knowing.
 *
 * So they are two sections, each drawing its control from `editableBy` on the
 * settings document rather than from a table this screen keeps, with the step-up
 * an officer section needs and the receipt line every applied change gets
 * ({@link SettingsControl}). An operator sees the endpoint — reading it is their
 * job — and sees no field for it.
 *
 * ## This component holds no state
 *
 * Every control takes its handler as a prop and a handler that is absent is a
 * frame rather than a control, which is why the stories mount every stage with
 * none. The conversation with the node is `LiveAgentSettings`.
 *
 * ## The credential
 *
 * Never its value, at any role, in any state — and, since SUP-1405, not even
 * *whether one is set*: `modelEndpointSettingsSchema` deliberately carries no
 * field for it, because a settings document is signed and kept and a credential
 * lives in the pack's unsigned `credentials` sibling (SUP-1296). The design frame
 * drew a `Set` / `Not set` badge; the node serves nothing behind it, and a badge
 * with nothing behind it on a screen about honesty is the one thing this surface
 * may not do. The card says what is true instead.
 */
export function AgentSettingsPage({
  identity,
  settings,
  editableBy,
  editable = true,
  endpointDraft,
  samplingDraft,
  endpointState,
  samplingState,
  onEndpointField,
  onSamplingField,
  onEndpointReason,
  onSamplingReason,
  onApplyEndpoint,
  onApplySampling,
  onDiscardEndpoint,
  onDiscardSampling,
  onReload,
  signInHref,
  className,
}: {
  identity: Identity;
  /** The settings in force, which is what the fields fall back to. */
  settings: Settings;
  /** `editableBy` off `GET /internal/console/settings`. The node's own answer. */
  editableBy: EditableBy;
  editable?: boolean;
  /** What is in the fields now. Absent means: what is applied. */
  endpointDraft?: EndpointSettings;
  samplingDraft?: SamplingSettings;
  endpointState?: SectionState;
  samplingState?: SectionState;
  onEndpointField?: (field: keyof EndpointSettings, value: string) => void;
  onSamplingField?: (field: keyof SamplingSettings, value: string) => void;
  onEndpointReason?: (text: string) => void;
  onSamplingReason?: (text: string) => void;
  onApplyEndpoint?: () => void;
  onApplySampling?: () => void;
  onDiscardEndpoint?: () => void;
  onDiscardSampling?: () => void;
  onReload?: () => void;
  signInHref?: string;
  className?: string;
}) {
  const copy = operator.sessions;
  const endpoint = endpointDraft ?? settings.endpoint;
  const sampling = samplingDraft ?? settings.sampling;
  const officerMay = editable && mayChange(identity.role, 'model.endpoint', editableBy);
  const operatorMay = editable && mayChange(identity.role, 'model.sampling', editableBy);

  return (
    <ConsoleMain className={className}>
      <SessionBanner identity={identity} {...(signInHref === undefined ? {} : { href: signInHref })} />
      <PageHead title={copy.agentTitle} lede={copy.agentNote} />

      {editable ? null : <ReadOnlyDeployment />}

      {/* A pack with no model dependency has neither half, and that is a
          deployment rather than an empty form: every laboratory of the cohort
          answers from its own records and reasons over nothing. */}
      {settings.endpoint === undefined && settings.sampling === undefined ? (
        <section
          className="rounded-xl border border-dashed border-border-strong bg-surface-2 p-6"
          aria-label={copy.noModel}
        >
          <h2 className="text-xl leading-tight font-semibold">{copy.noModel}</h2>
          <p className="mt-2 max-w-[80ch] text-sm leading-relaxed text-muted-foreground">{copy.noModelNote}</p>
        </section>
      ) : null}

      {endpoint === undefined ? null : (
        <section className="rounded-xl border border-border bg-surface-1 p-6" aria-label={copy.endpoint}>
          <h2 className="text-xl leading-tight font-semibold">{copy.endpoint}</h2>
          <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.endpointNote}</p>

          <div className="mt-5 grid grid-cols-2 gap-5 *:min-w-0">
            <Field
              id="endpoint-hostname"
              label={copy.hostname}
              value={endpoint.hostname}
              applied={settings.endpoint?.hostname}
              editable={officerMay}
              mono
              {...(onEndpointField === undefined ? {} : { onChange: (value) => onEndpointField('hostname', value) })}
            />
            <Field
              id="endpoint-model"
              label={copy.model}
              value={endpoint.model}
              applied={settings.endpoint?.model}
              editable={officerMay}
              mono
              {...(onEndpointField === undefined ? {} : { onChange: (value) => onEndpointField('model', value) })}
            />
            <Field
              id="endpoint-cloud"
              label={copy.cloud}
              value={endpoint.cloud}
              applied={settings.endpoint?.cloud}
              editable={officerMay}
              note={copy.cloudNote}
              mono
              {...(onEndpointField === undefined ? {} : { onChange: (value) => onEndpointField('cloud', value) })}
            />
            <Field
              id="endpoint-cloud-build"
              label={copy.cloudBuild}
              value={endpoint.cloudBuild}
              applied={settings.endpoint?.cloudBuild}
              editable={officerMay}
              mono
              {...(onEndpointField === undefined ? {} : { onChange: (value) => onEndpointField('cloudBuild', value) })}
            />
            <Field
              id="endpoint-base-path"
              label={copy.basePath}
              value={endpoint.basePath}
              applied={settings.endpoint?.basePath}
              editable={officerMay}
              note={copy.basePathNote}
              mono
              {...(onEndpointField === undefined ? {} : { onChange: (value) => onEndpointField('basePath', value) })}
            />
            <div className="min-w-0">
              <p className="text-eyebrow font-semibold uppercase text-faint-foreground">{copy.apiKey}</p>
              <p className="mt-1.5 max-w-[60ch] text-sm leading-relaxed text-muted-foreground">{copy.apiKeyNote}</p>
            </div>
          </div>

          <SettingsControl
            className="mt-5"
            identity={identity}
            section="model.endpoint"
            editableBy={editableBy}
            editable={editable}
            changed={changedEndpoint(settings.endpoint, endpoint)}
            applyLabel={copy.saveEndpoint}
            {...sectionProps(endpointState)}
            {...(onEndpointReason === undefined ? {} : { onReason: onEndpointReason })}
            {...(onApplyEndpoint === undefined ? {} : { onApply: onApplyEndpoint })}
            {...(onDiscardEndpoint === undefined ? {} : { onDiscard: onDiscardEndpoint })}
            {...(onReload === undefined ? {} : { onReload })}
            {...(signInHref === undefined ? {} : { signInHref })}
          />
        </section>
      )}

      {sampling === undefined ? null : (
        <section className="rounded-xl border border-border bg-surface-1 p-6" aria-label={copy.sampling}>
          <h2 className="text-xl leading-tight font-semibold">{copy.sampling}</h2>
          <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.samplingNote}</p>

          <div className="mt-5 grid grid-cols-4 gap-5 *:min-w-0">
            {(
              [
                ['temperature', copy.temperature],
                ['topP', copy.topP],
                ['seed', copy.seed],
                ['maxOutputTokens', copy.maxOutputTokens],
              ] as const
            ).map(([field, label]) => (
              <Field
                key={field}
                id={`sampling-${field}`}
                label={label}
                value={sampling[field]}
                applied={settings.sampling?.[field]}
                editable={operatorMay}
                numeric
                {...(onSamplingField === undefined ? {} : { onChange: (value) => onSamplingField(field, value) })}
              />
            ))}
          </div>

          <SettingsControl
            className="mt-5"
            identity={identity}
            section="model.sampling"
            editableBy={editableBy}
            editable={editable}
            changed={changedSampling(settings.sampling, sampling)}
            applyLabel={copy.saveSampling}
            {...sectionProps(samplingState)}
            {...(onSamplingReason === undefined ? {} : { onReason: onSamplingReason })}
            {...(onApplySampling === undefined ? {} : { onApply: onApplySampling })}
            {...(onDiscardSampling === undefined ? {} : { onDiscard: onDiscardSampling })}
            {...(onReload === undefined ? {} : { onReload })}
            {...(signInHref === undefined ? {} : { signInHref })}
          />
        </section>
      )}
    </ConsoleMain>
  );
}

function changedEndpoint(applied: EndpointSettings | undefined, draft: EndpointSettings): boolean {
  if (applied === undefined) return false;
  return (Object.keys(applied) as (keyof EndpointSettings)[]).some((field) => applied[field] !== draft[field]);
}

function changedSampling(applied: SamplingSettings | undefined, draft: SamplingSettings): boolean {
  if (applied === undefined) return false;
  return (Object.keys(applied) as (keyof SamplingSettings)[]).some((field) => applied[field] !== draft[field]);
}
