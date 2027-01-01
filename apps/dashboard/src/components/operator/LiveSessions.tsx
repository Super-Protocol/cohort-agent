'use client';

import type { ConsoleSessionTemplate, SessionList, SessionParameters, SessionStart } from '@cohort-agent/schemas';
import { useCallback, useEffect, useMemo, useState } from 'react';

import { readSessionList, readSessionTemplate, refusalOf, startSession, stopSession } from '@/lib/console-client';
import type { Identity, SessionTemplate } from '@/lib/operator';
import { sessionSummariesOf } from '@/lib/product/compose';
import {
  hasBrief,
  parametersBody,
  templateOf,
  withClass,
  withCriterion,
  withCriterionValue,
  withOutputKind,
  withPeer,
} from '@/lib/session-draft';
import { SessionsPage, type SessionsStage } from './SessionsPage';
import type { SectionRefusal } from './SettingsControl';
import { useWhoAmI } from './useWhoAmI';

/**
 * The sessions screen, on the node (ADR-010 §5.1, SUP-1403 endpoints,
 * SUP-1420 mount).
 *
 * `SessionsPage` is the screen and holds no state; this is the conversation with
 * the node behind it. Two reads and two writes, and nothing on the screen is
 * computed that the node would have had to sign.
 *
 * ## The list re-reads on a timer and the template does not
 *
 * A session list changes without anybody on this screen doing anything, and that
 * is the difference between it and every other console document: a peer opens a
 * session by naming its id in a hello, and this node files its own half of it.
 * Nobody here asked for that row and nothing on this screen caused it, so the
 * list is polled — the same five seconds the Session Room's own rail is content
 * with, over one document the node serves from memory.
 *
 * The catalogue a start is built from changes only when an **officer applies
 * something**, so it is re-read on the two occasions that can have happened
 * under an open form: after a refusal, and after a start. A poll of it would be a
 * request per tick against a document that moves once a week.
 *
 * ## A start is not awaited into a result
 *
 * The node answers 202: the id is minted, `sessions/<id>.json` is signed and
 * `session.started` is written, and the act it opened — a handshake per
 * laboratory plus a model call per note — is still running. So what this screen
 * does with the answer is name the id and offer the Session Room, which is where
 * the receipts of that id are read. Waiting for the act here would be a console
 * holding a connection open for minutes and calling it a form submission.
 *
 * ## What it keeps of a start, and why that is the re-run
 *
 * The parameters of the last start stay in this component, because the node
 * serves a session's parameters as a **hash** and not as a document: the row of
 * a session another browser started carries `parametersHash` and nothing to
 * re-run from. A "run again" offered on every row would be offering to re-run the
 * brief under another session's name, so it is offered for the question this
 * screen asked and nothing else.
 */
const LIST_POLL_MS = 5_000;

export function LiveSessions({
  identity: initialIdentity,
  initial,
  initialTemplate,
  roomSessionId,
  signInHref,
  boundaryHref,
  roomHref,
}: {
  /** Who is signed in, as the node read the token on the server render. */
  identity: Identity;
  /** The sessions this node holds, read on the server with the same token. */
  initial: SessionList;
  /** What a start may be built out of, or `null` where the node did not answer. */
  initialTemplate: ConsoleSessionTemplate | null;
  /**
   * Which session the Session Room is about, as the node answered on the server.
   *
   * The node's own rule and never this screen's guess at it: the room is the
   * newest **published** session with a receipt in it, which is not the newest row
   * of the list — a session a caller opened and this node then DECLINED has a
   * receipt and is published by nothing. A start moves the room onto the session
   * it minted, which is why the id of a start taken on this screen replaces it.
   */
  roomSessionId?: string;
  signInHref: string;
  boundaryHref?: string;
  /**
   * Where the Session Room is.
   *
   * One room, on `/`, and it is the room of the session the node reports as in
   * force — the newest one it has written a receipt in (`SessionViewService.live`).
   * A start makes the new session that one, which is why the answer to a start
   * lands here; a row for any other session stays a row rather than a link to the
   * wrong room (SUP-1344).
   */
  roomHref?: string;
}) {
  const live = useWhoAmI();
  const identity = live !== null && 'identity' in live ? live.identity : initialIdentity;

  const [list, setList] = useState<SessionList>(initial);
  const [catalogue, setCatalogue] = useState<ConsoleSessionTemplate | null>(initialTemplate);
  const [draft, setDraft] = useState<SessionTemplate | undefined>(undefined);
  const [stage, setStage] = useState<SessionsStage>('list');
  const [refusal, setRefusal] = useState<SectionRefusal | undefined>(undefined);
  const [started, setStarted] = useState<{ id: string; asking: readonly string[] } | undefined>(undefined);
  /**
   * A start this screen is waiting for the node's answer to.
   *
   * Kept apart from the stage because a re-run has no form to be busy in: the
   * control it was pressed on is what says so, and a second press while the first
   * is in flight would be a second session nobody asked for.
   */
  const [starting, setStarting] = useState(false);
  const [asked, setAsked] = useState<SessionParameters | undefined>(undefined);
  /** Which session the running card and the stop are about, once one is chosen. */
  const [about, setAbout] = useState<string | undefined>(undefined);

  const reloadList = useCallback(async (): Promise<void> => {
    const next = await readSessionList();
    /* A read that did not answer leaves the rows that are on screen. The node
       being briefly unreachable is not the same claim as this organization
       holding no sessions, and a list that emptied itself on one failed poll
       would make it. */
    if (next !== undefined) setList(next);
  }, []);

  const reloadTemplate = useCallback(async (): Promise<void> => {
    const next = await readSessionTemplate();
    if (next !== undefined) setCatalogue(next);
  }, []);

  useEffect(() => {
    const timer = setInterval(() => void reloadList(), LIST_POLL_MS);
    return () => clearInterval(timer);
  }, [reloadList]);

  /**
   * The session the running card is about: the one chosen, or the newest open one.
   *
   * Newest first is the order the node serves, so the first row with no
   * `stoppedAt` on it is the session still running — which on a deployment whose
   * console nobody has used is the bootstrap session, and that is exactly the row
   * whose card has to say it cannot be stopped rather than hide the fact behind
   * an absent control.
   */
  const subject = useMemo(
    () => list.sessions.find((session) => session.id === about) ?? list.sessions.find((s) => s.stoppedAt === undefined),
    [list.sessions, about],
  );

  const sessions = useMemo(() => sessionSummariesOf(list.sessions), [list.sessions]);

  /* A start moves the room onto the session it minted — the node publishes a
     console-started session and `session.started` is its first receipt — so the id
     this screen just started is the room's, and otherwise it is the one the node
     answered with on the server render. */
  const room = started?.id ?? roomSessionId;

  /**
   * Whether this node has a question to ask at all (SUP-1454).
   *
   * The question a session asks is the study brief's, and a node whose pack
   * carries none serves no `parameters` — which is every laboratory of a cohort.
   * The node already answers a start on such a deployment with `accepted: false`
   * and `no-study-brief` ({@link reasonOf}), and this is the same fact read off
   * the catalogue before the control is pressed: no start, and the screen's own
   * sentence rather than a form whose *Start the session* nothing can enable.
   *
   * A catalogue the node did **not** answer is not that claim: it says nothing
   * about what this organization's pack carries, and a screen that read *no
   * study brief* out of a failed read would be stating a deployment's contents
   * from a network error.
   */
  const brief = catalogue === null || hasBrief(catalogue);

  /** The form, opened on the catalogue the node is running against. */
  const open = useCallback((): void => {
    if (catalogue === null) return;
    const template = templateOf(catalogue);
    if (template === undefined) return;
    setDraft(template);
    setRefusal(undefined);
    setStarted(undefined);
    setStage('template');
  }, [catalogue]);

  const edit = useCallback((change: (template: SessionTemplate) => SessionTemplate): void => {
    setDraft((before) => (before === undefined ? before : change(before)));
  }, []);

  /**
   * One start, with the node's answer turned into this screen's state.
   *
   * `accepted: false` is not a refusal and not a fault: a node with no study
   * brief has nothing to ask and a node already running an act says so. Both are
   * the node's own `reason`, drawn as the state the screen is in rather than as
   * something that went wrong.
   *
   * ## Where a refusal lands is where the start came from
   *
   * `from` is the stage to return to, and it is an argument rather than a
   * constant because the two starts this screen has are not the same screen. A
   * start from the form returns to the form: the draft is still there, the
   * operator is going to change one field and press it again, and `starting` is
   * that form's own busy state.
   *
   * A **re-run** has no draft at all — it asks the parameters this screen already
   * asked with — so it returns to the page. Sending it to `template` put the
   * screen in a state it cannot draw: no form, because there is no draft behind
   * one; no running card and no *Start a session*, because both are the page's;
   * and the refusal panel's re-read does not move a stage. Only a browser reload
   * recovered it, and the node produces that refusal for the most ordinary reason
   * there is — pressing *Ask the same question again* while the first act is still
   * in flight (CTO review of PR #132).
   */
  const launch = useCallback(
    async (parameters: SessionParameters | undefined, from: 'template' | 'list'): Promise<void> => {
      if (parameters === undefined) return;
      setRefusal(undefined);
      /* `starting` is the form's own busy state and the form is on screen only
         while there is a draft. A re-run's busy state is its own control's. */
      setStage(from === 'template' ? 'starting' : 'list');
      setStarting(true);
      try {
        const answer = await startSession(parameters);
        if (answer.kind === 'ok') {
          const body = answer.body as SessionStart;
          await Promise.all([reloadList(), reloadTemplate()]);
          if (!body.accepted) {
            // Nothing was minted, and the id in the answer is the bootstrap one.
            setRefusal({ kind: 'state', reason: reasonOf(body) });
            setStage(from);
            return;
          }
          setAsked(parameters);
          setStarted({ id: body.sessionId, asking: body.asking });
          setAbout(body.sessionId);
          setDraft(undefined);
          /* Back to the page, where the card for the session that is now running is
             drawn from the list rather than from having just started it — which is
             what makes it survive a reload. */
          setStage('list');
          return;
        }
        /* A start that may have landed is read back, and a start the node answered
           is not: a 422 names a field the operator is about to change, a 403 names
           the role or the authentication, and only a lost answer leaves a session
           that might exist. The draft is kept in every case but the role refusal,
           where there is nothing for this person to be drafting. */
        if (answer.kind === 'unavailable' || answer.kind === 'stale') await reloadList();
        if (answer.kind === 'uncheckable' || answer.kind === 'stale') await reloadTemplate();
        if (answer.kind === 'role') setDraft(undefined);
        setRefusal(refusalOf(answer));
        setStage(answer.kind === 'role' ? 'list' : from);
      } finally {
        setStarting(false);
      }
    },
    [reloadList, reloadTemplate],
  );

  const stop = useCallback(async (): Promise<void> => {
    if (subject === undefined) return;
    setRefusal(undefined);
    const answer = await stopSession(subject.id);
    await reloadList();
    if (answer.kind === 'ok') {
      setStage('list');
      setAbout(undefined);
      return;
    }
    setRefusal(refusalOf(answer));
    setStage('list');
  }, [reloadList, subject]);

  return (
    <SessionsPage
      identity={identity}
      sessions={sessions}
      brief={brief}
      stage={stage}
      {...(draft === undefined ? {} : { template: draft })}
      {...(subject === undefined
        ? {}
        : {
            running: {
              id: subject.id,
              startedAt: startedAtOf(sessions, subject.id),
              /* The node's own answer and never a guess at which id the bootstrap
                 one is; a session already stopped has no second end to write. */
              stoppable: subject.stoppable && subject.stoppedAt === undefined,
              open: subject.open,
            },
          })}
      {...(refusal === undefined ? {} : { refusal })}
      {...(started === undefined ? {} : { started })}
      /* One row opens, and it is the session the node reports as in force: the
         Session Room is that session's room and nothing else's, so every other row
         stays a row (SUP-1344). */
      {...(roomHref === undefined || room === undefined ? {} : { sessionHrefs: { [room]: roomHref } })}
      {...(roomHref === undefined || subject === undefined || subject.id !== room ? {} : { roomHref })}
      {...(boundaryHref === undefined ? {} : { boundaryHref })}
      signInHref={signInHref}
      onStart={catalogue === null ? undefined : open}
      onOutputKind={(kind) => edit((template) => withOutputKind(template, kind))}
      onClass={(id, selected) => edit((template) => withClass(template, id, selected))}
      onPeer={(organization, selected) => edit((template) => withPeer(template, organization, selected))}
      onCriterion={(id, selected) => edit((template) => withCriterion(template, id, selected))}
      onCriterionValue={(id, value, selected) => edit((template) => withCriterionValue(template, id, value, selected))}
      onLaunch={() => {
        if (draft !== undefined) void launch(parametersBody(draft), 'template');
      }}
      onDiscard={() => {
        setDraft(undefined);
        setRefusal(undefined);
        setStage('list');
      }}
      onStop={() => {
        setRefusal(undefined);
        setStage('stopping');
      }}
      onConfirmStop={() => void stop()}
      onCancelStop={() => setStage('list')}
      /* A re-run is a start with the parameters this screen asked with, which is
         the only set of parameters it holds: the node serves every other row's as
         a hash. */
      {...(asked === undefined ? {} : { onRerun: () => void launch(asked, 'list') })}
      rerunning={starting && stage === 'list'}
      onReload={() => void Promise.all([reloadList(), reloadTemplate()])}
    />
  );
}

/**
 * Why nothing was started, in the node's own words.
 *
 * Two reasons and neither is a fault: a deployment with no study brief asks
 * nothing, and one already running an act holds one at a time. The sentence is
 * the console's, because the node serves a reason code and never English
 * (SUP-1292).
 */
function reasonOf(start: SessionStart): string {
  if (start.reason === 'no-study-brief') {
    return 'This deployment carries no study brief, so it has no question to ask. A brief is part of the signed pack it is deployed with.';
  }
  return 'This node is already running an act, and it runs one at a time. The session on this list is the one it is running; start another once it has finished.';
}

/** When a session started, in the words the list already renders it in. */
function startedAtOf(sessions: readonly { id: string; startedAt: string }[], id: string): string {
  return sessions.find((session) => session.id === id)?.startedAt ?? '';
}
