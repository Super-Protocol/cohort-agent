'use client';

import { useId } from 'react';
import { SessionsList } from '@/components/console/SessionsList';
import { ElsewhereNote } from '@/components/primitives/ElsewhereNote';
import { operator } from '@/copy/operator';
import { cn } from '@/lib/cn';
import type { Identity, SessionParameters } from '@/lib/operator';
import { may } from '@/lib/operator';
import { fill } from '@/lib/product/compose';
import type { SessionSummary } from '@/lib/room';
import { Action, ActionLink } from './Action';
import { ApplyPanel } from './ApplyPanel';
import { ConsoleMain, PageHead } from './ConsoleShell';
import { StandardChip } from './StandardChip';

/**
 * Running something — the operator's half of the product.
 *
 * ## The form is bounded by the organization's own sentence
 *
 * Every option offered here is one the applied boundary permits. Not because the
 * node would admit a worse one — it would refuse it, at the boundary, and write a
 * receipt saying so — but because a form that lets an operator build a question
 * their own organization forbids is a form whose purpose is to be refused. The
 * sentence is the shape of the form, and the note under it says so.
 *
 * A peer with no approval is in the list and cannot be chosen: leaving it out
 * would answer "why can I not ask Lab D" with silence, and the answer — nobody
 * has approved a version of it — is one click away on the peers page.
 */
export function SessionsPage({
  identity,
  parameters,
  agent,
  sessions,
  sessionHrefs,
  running,
  roomHref,
  stage = 'start',
  settingStage = 'idle',
}: {
  identity: Identity;
  parameters: SessionParameters;
  /** The settings the agent runs under, as the node serves them. */
  agent: { model: string; sampling: string; rails?: string };
  sessions: readonly SessionSummary[];
  sessionHrefs?: Readonly<Record<string, string | undefined>>;
  /** The session this node is in, when it is in one. */
  running?: { when: string };
  roomHref?: string;
  stage?: 'start' | 'running' | 'finished';
  /**
   * Which agent setting is being changed, if any.
   *
   * Sampling is the operator's and the model endpoint is the officer's
   * (ADR-010 §5.2), and both go the way a boundary change goes: review, apply,
   * the node signs, a receipt. Same panel, so it is the same act.
   */
  settingStage?: 'idle' | 'sampling' | 'model';
}) {
  const operates = may(identity.role, 'sessions');
  const settingField = useId();

  return (
    <ConsoleMain>
      <PageHead title={operator.sessions.title} lede={operator.sessions.lede} />

      {!operates ? (
        <ElsewhereNote title={operator.sessions.start} note={operator.sessions.startNoteViewer} />
      ) : stage === 'finished' && running !== undefined ? (
        <section className="rounded-xl border border-border bg-surface-1 p-6" aria-label={operator.sessions.finished}>
          <h2 className="text-xl leading-tight font-semibold">{operator.sessions.finished}</h2>
          <p className="mt-2 max-w-[72ch] text-sm text-muted-foreground">
            {fill(operator.sessions.finishedNote, { when: running.when })}
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Action tone="signing">{operator.sessions.rerun}</Action>
            {roomHref === undefined ? null : <ActionLink href={roomHref}>{operator.sessions.open}</ActionLink>}
            <p className="text-sm text-muted-foreground">{operator.sessions.rerunNote}</p>
          </div>
        </section>
      ) : stage === 'running' && running !== undefined ? (
        <section
          className="rounded-xl border border-primary-border bg-primary-surface p-6"
          aria-label={operator.sessions.running}
        >
          <h2 className="text-xl leading-tight font-semibold">{operator.sessions.running}</h2>
          <p className="mt-2 max-w-[72ch] text-sm text-muted-foreground">
            {fill(operator.sessions.runningNote, { when: running.when })}
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            {roomHref === undefined ? null : (
              <ActionLink href={roomHref} tone="signing">
                {operator.sessions.open}
              </ActionLink>
            )}
            <Action tone="undo">{operator.sessions.stop}</Action>
            <p className="text-sm text-muted-foreground">{operator.sessions.stopNote}</p>
          </div>
        </section>
      ) : (
        <StartSession parameters={parameters} />
      )}

      <section className="rounded-xl border border-border bg-surface-1 p-6" aria-label={operator.sessions.agentTitle}>
        <h2 className="text-xl leading-tight font-semibold">{operator.sessions.agentTitle}</h2>
        <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{operator.sessions.agentNote}</p>
        {/* Three facts with three owners, and the owner is on the label: which
            model this agent may talk to is a trust decision and the officer's,
            how it samples is the operator's, and the rails are config the
            officer signs (ADR-010 §5.2, §8.2). */}
        {/* The control sits on the fact it changes, and only for the role that
            owns that fact — never a disabled button (SUP-1344). */}
        <dl className="mt-4 grid grid-cols-3 gap-5 *:min-w-0">
          <div>
            <dt className="text-eyebrow font-semibold uppercase text-faint-foreground">
              {operator.sessions.model}
              <span className="ml-2 font-medium normal-case text-muted-foreground">{operator.sessions.modelOwner}</span>
            </dt>
            <dd className="mt-1.5 font-mono text-sm break-all">{agent.model}</dd>
            {may(identity.role, 'model') ? (
              <dd className="mt-2">
                <Action>{operator.sessions.change}</Action>
              </dd>
            ) : identity.role === 'operator' ? (
              <dd className="mt-2 text-sm text-muted-foreground">{operator.sessions.modelNoteOperator}</dd>
            ) : null}
          </div>
          <div>
            <dt className="text-eyebrow font-semibold uppercase text-faint-foreground">
              {operator.sessions.sampling}
              <span className="ml-2 font-medium normal-case text-muted-foreground">
                {operator.sessions.samplingOwner}
              </span>
            </dt>
            <dd className="mt-1.5 font-mono text-sm">{agent.sampling}</dd>
            {may(identity.role, 'sampling') ? (
              <dd className="mt-2">
                <Action>{operator.sessions.change}</Action>
              </dd>
            ) : null}
          </div>
          <div>
            <dt className="flex items-center gap-2 text-eyebrow font-semibold uppercase text-faint-foreground">
              {operator.sessions.rails}
              <StandardChip id="guardrails" />
            </dt>
            <dd className="mt-1.5 font-mono text-sm break-all">
              {agent.rails === undefined ? (
                <span className="font-sans text-muted-foreground">{operator.sessions.noRails}</span>
              ) : (
                agent.rails
              )}
            </dd>
          </div>
        </dl>
      </section>

      {settingStage === 'idle' ? null : (
        <ApplyPanel
          identity={identity}
          title={settingStage === 'sampling' ? operator.sessions.changeSampling : operator.sessions.changeModel}
          note={settingStage === 'sampling' ? operator.sessions.changeSamplingNote : operator.sessions.changeModelNote}
          impact={settingStage === 'sampling' ? operator.sessions.samplingImpact : operator.sessions.modelImpact}
          action={operator.sessions.change}
        >
          <div className="flex flex-col gap-1.5">
            <label htmlFor={settingField} className="text-eyebrow font-semibold uppercase text-faint-foreground">
              {settingStage === 'sampling' ? operator.sessions.sampling : operator.sessions.model}
            </label>
            <input
              id={settingField}
              type="text"
              readOnly
              defaultValue={settingStage === 'sampling' ? agent.sampling : agent.model}
              className="h-11 max-w-[60ch] rounded-[0.5625rem] border border-border-strong bg-surface-2 px-3.5 font-mono text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            />
          </div>
        </ApplyPanel>
      )}

      <SessionsList sessions={sessions} hrefs={sessionHrefs} />
    </ConsoleMain>
  );
}

function StartSession({ parameters, className }: { parameters: SessionParameters; className?: string }) {
  return (
    <section
      className={cn('rounded-xl border border-border bg-surface-1 p-6', className)}
      aria-label={operator.sessions.start}
    >
      <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1">
          <h2 className="text-xl leading-tight font-semibold">{operator.sessions.start}</h2>
          <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">
            {operator.sessions.boundedNote}
          </p>
        </div>
        <span className="shrink-0 rounded-full border border-primary-border bg-primary-surface px-2.5 py-1 text-xs font-semibold text-primary">
          {operator.sessions.bounded}
        </span>
      </div>

      <div className="mt-5 grid grid-cols-[minmax(0,14rem)_minmax(0,14rem)_minmax(0,1fr)] gap-5">
        <Choice label={operator.sessions.kind} value={parameters.kind} options={parameters.kinds} />
        <Choice label={operator.sessions.minimum} value={parameters.minimum} options={parameters.minimums} />
        <fieldset className="min-w-0">
          <legend className="text-eyebrow font-semibold uppercase text-faint-foreground">
            {operator.sessions.classes}
          </legend>
          <div className="mt-2 flex flex-wrap gap-x-5 gap-y-2">
            {parameters.classes.map((attribute) => (
              <label key={attribute.id} className="flex items-center gap-2 text-sm">
                <input type="checkbox" readOnly checked={attribute.selected} className="size-4 accent-primary" />
                {attribute.label}
              </label>
            ))}
          </div>
        </fieldset>
      </div>

      <fieldset className="mt-5">
        <legend className="flex items-center gap-2 text-eyebrow font-semibold uppercase text-faint-foreground">
          {operator.sessions.peers}
          {/* What crosses to each of them is an A2A envelope and nothing else. */}
          <StandardChip id="a2a" />
        </legend>
        <div className="mt-2 flex flex-wrap gap-x-5 gap-y-2">
          {parameters.peers.map((peer) => (
            <label
              key={peer.name}
              className={cn('flex items-center gap-2 text-sm', !peer.approved && 'text-muted-foreground')}
            >
              <input
                type="checkbox"
                readOnly
                checked={peer.selected}
                disabled={!peer.approved}
                className="size-4 accent-primary"
              />
              {peer.name}
              {peer.approved ? null : (
                <span className="rounded-full border border-border bg-surface-2 px-2 py-0.5 text-xs">
                  {operator.peers.notApproved}
                </span>
              )}
            </label>
          ))}
        </div>
      </fieldset>

      <Action tone="signing" size="lg" className="mt-6">
        {operator.sessions.launch}
      </Action>
    </section>
  );
}

/** A choice out of what the boundary permits, as a native select. */
function Choice({ label, value, options }: { label: string; value: string; options: readonly string[] }) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className="text-eyebrow font-semibold uppercase text-faint-foreground">
        {label}
      </label>
      <select
        id={id}
        defaultValue={value}
        className="h-11 rounded-[0.5625rem] border border-border-strong bg-surface-2 px-3 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        {options.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    </div>
  );
}
