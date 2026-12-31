'use client';

import type { ConsoleDataSources, ConsoleSettings } from '@cohort-agent/schemas';
import { useCallback, useMemo, useState } from 'react';

import { applySection, readDataSources, readSettings, refusalOf } from '@/lib/console-client';
import type { Identity } from '@/lib/operator';
import { datasetsOf } from '@/lib/settings-draft';
import type { SectionState } from './SettingsControl';
import { SourcesPage } from './SourcesPage';
import { useWhoAmI } from './useWhoAmI';

/**
 * The data sources screen, on the node (ADR-010 §5.3, SUP-1405).
 *
 * `SourcesPage` is the screen and holds no state; this is the conversation behind
 * it. One write — `settings.section: data.source` — and two re-reads, because two
 * documents say what this screen shows and only one of them moves on an apply:
 * the settings carry what is **bound** and the generation the apply compares
 * against, and `GET /internal/console/data-sources` carries the list, joined to
 * the signed entity set.
 *
 * Both are re-read after an apply and after a 409, and the list for a reason of
 * its own: `bound` is on it too, so a list left from before the apply would show
 * the previous dataset marked as bound beside a receipt saying otherwise.
 *
 * The list is an operator's read. A viewer gets `undefined` from it, which is
 * `listed: false` on the screen — the sentence saying whose read it is, with what
 * is bound still on the page, because that comes from the settings document every
 * role may read.
 */
export function LiveSources({
  identity: initialIdentity,
  initial,
  initialSources,
  server,
  boundaryHref,
  signInHref,
}: {
  identity: Identity;
  /** The settings this node is running, read on the server with the same token. */
  initial: ConsoleSettings;
  /** The datasets, or `null` where this person's role does not read them. */
  initialSources: ConsoleDataSources | null;
  server?: { name: string; version?: string; tools: readonly string[] };
  boundaryHref?: string;
  signInHref: string;
}) {
  const live = useWhoAmI();
  const identity = live !== null && 'identity' in live ? live.identity : initialIdentity;

  const [page, setPage] = useState<ConsoleSettings>(initial);
  const [sources, setSources] = useState<ConsoleDataSources | null>(initialSources);
  const [selected, setSelected] = useState<string | null | undefined>(undefined);
  const [state, setState] = useState<SectionState>({});

  const datasets = useMemo(() => (sources === null ? [] : datasetsOf(sources)), [sources]);

  const reload = useCallback(async (): Promise<void> => {
    const [next, listed] = await Promise.all([readSettings(), readDataSources()]);
    if (next !== undefined) {
      setPage((before) => (before.generation === next.generation && before.editable === next.editable ? before : next));
    }
    // A list that did not come back leaves the one on screen alone: it is the
    // same document it was, and emptying it would be this screen reporting a
    // records server that went away on the strength of one failed read.
    if (listed !== undefined) setSources(listed);
  }, []);

  const apply = useCallback(async (): Promise<void> => {
    if (selected === undefined) return;
    setState((before) => ({ ...before, stage: 'signing' }));
    const answer = await applySection({
      section: 'data.source',
      value: { datasetId: selected },
      baseGeneration: page.generation,
      reason: state.reason ?? '',
    });
    if (answer.kind === 'ok') {
      const body = answer.body as { generation: number; receiptSpanId: string };
      setSelected(undefined);
      await reload();
      setState({ stage: 'signed', generation: body.generation, receiptSpanId: body.receiptSpanId });
      return;
    }
    if (answer.kind === 'role') {
      setSelected(undefined);
      setState({ stage: 'refused', refusal: refusalOf(answer) });
      return;
    }
    /* A 422 keeps the choice: the dataset the operator picked is the one their
       officer has to declare, and a screen that dropped it would leave them
       re-finding the row the refusal was about. A `stale-auth` keeps it for the
       same reason, and is not re-read: the node answered and nothing landed. */
    if (answer.kind === 'stale' || answer.kind === 'unavailable') await reload();
    setState((before) => ({ ...before, stage: 'refused', refusal: refusalOf(answer) }));
  }, [selected, page.generation, state.reason, reload]);

  return (
    <SourcesPage
      identity={identity}
      editableBy={page.editableBy}
      editable={page.editable}
      bound={page.settings.dataSource.datasetId}
      datasets={datasets}
      available={sources?.available ?? false}
      listed={sources !== null}
      {...(selected === undefined ? {} : { selected })}
      state={state}
      {...(server === undefined ? {} : { server })}
      {...(boundaryHref === undefined ? {} : { boundaryHref })}
      signInHref={signInHref}
      onSelect={(datasetId) => {
        setState((before) => ({ ...before, stage: 'read' }));
        setSelected(datasetId);
      }}
      onReason={(text) => setState((before) => ({ ...before, reason: text }))}
      onApply={() => void apply()}
      onDiscard={() => {
        setSelected(undefined);
        setState({});
      }}
      onReload={() => {
        void (async () => {
          await reload();
          setSelected(undefined);
          setState({});
        })();
      }}
    />
  );
}
