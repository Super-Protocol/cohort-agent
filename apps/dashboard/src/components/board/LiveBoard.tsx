'use client';

import { useEffect, useState } from 'react';

import type { BoardState } from '@/lib/session';
import { DemoBoard, DemoBoardUnavailable } from './DemoBoard';

/** What the stream sends: a board, or the reason there is none. */
type BoardRead = { board: BoardState } | { unavailable: 'unreachable' };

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
 * It holds no timer and no scene index. The only thing that advances this
 * component is an event from the node.
 */
export function LiveBoard({ source = '/api/board' }: LiveBoardProps) {
  const [read, setRead] = useState<BoardRead | null>(null);

  useEffect(() => {
    const events = new EventSource(source);
    events.onmessage = (event: MessageEvent<string>) => {
      try {
        setRead(JSON.parse(event.data) as BoardRead);
      } catch {
        setRead({ unavailable: 'unreachable' });
      }
    };
    // `EventSource` reconnects on its own; until it has, the node is not
    // answering and the screen is required to say so.
    events.onerror = () => setRead({ unavailable: 'unreachable' });
    return () => events.close();
  }, [source]);

  if (read === null) return <DemoBoardUnavailable reason="loading" />;
  if ('unavailable' in read) return <DemoBoardUnavailable reason={read.unavailable} />;
  return <DemoBoard state={read.board} />;
}
