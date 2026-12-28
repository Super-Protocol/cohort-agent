'use client';

import { useEffect, useState } from 'react';

import { type BoardRead, subscribeToBoard } from '@/lib/board/stream';
import { DemoBoard, DemoBoardUnavailable } from './DemoBoard';

export interface LiveBoardProps {
  /** The stream to subscribe to. Overridden only in tests. */
  source?: string;
}

/**
 * The board, subscribed to the node (SUP-1249).
 *
 * Three states and no fourth: nothing yet, unreachable, or a board the node
 * produced. There is no local state that survives a disconnect — when the stream
 * drops, the screen says the node is unreachable rather than continuing to show
 * the last thing it sent. A recording of a dashboard that kept drawing a node
 * that had gone away would be a recording of a mock-up.
 *
 * Unreachable is a state it leaves, too: `subscribeToBoard` reopens the stream
 * until the node answers, including after the refusal the hostname serves while
 * the node's Pod is being republished (SUP-1294).
 *
 * It holds no timer and no scene index. The only thing that advances this
 * component is an event from the node.
 */
export function LiveBoard({ source = '/api/board' }: LiveBoardProps) {
  const [read, setRead] = useState<BoardRead | null>(null);

  useEffect(() => subscribeToBoard({ source, open: (url) => new EventSource(url), onRead: setRead }), [source]);

  if (read === null) return <DemoBoardUnavailable reason="loading" />;
  if ('unavailable' in read) return <DemoBoardUnavailable reason={read.unavailable} />;
  return <DemoBoard state={read.board} />;
}
