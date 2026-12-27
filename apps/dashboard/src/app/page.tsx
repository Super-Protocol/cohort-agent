import { DemoBoard } from '@/components/board/DemoBoard';
import { boardLabs } from '@/fixtures/session';

/**
 * Design preview of the board.
 *
 * SUP-1249 replaces the fixture with the node's live session state (the shape is
 * `BoardState` in `src/lib/session.ts`) and keeps this route read-only. The fixture
 * import is the seam: when it is gone, nothing on this screen is drawn by the
 * dashboard itself.
 */
export default function Page() {
  return (
    <div className="min-h-dvh">
      <DemoBoard state={boardLabs} />
    </div>
  );
}
