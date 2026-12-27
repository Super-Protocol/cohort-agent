import { LiveBoard } from '@/components/board/LiveBoard';

/**
 * The filmed screen.
 *
 * Read-only and live: the board subscribes to `/api/board`, which reads this
 * node's session and the public status of the other organizations on it. There
 * is no fixture import here — `src/fixtures/session.ts` is for the stories and
 * the design check, and nothing in a deployment renders it.
 */
export default function Page() {
  return (
    <div className="min-h-dvh">
      <LiveBoard />
    </div>
  );
}
