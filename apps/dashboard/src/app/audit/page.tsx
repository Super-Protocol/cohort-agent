import { LiveBoard } from '@/components/board/LiveBoard';

/**
 * The audit board (SUP-1245 design, SUP-1249 wiring) — the screen the stage-4
 * recording was filmed from, kept where it can still be opened.
 *
 * The product surface replaced it at `/` in SUP-1312. It is not a second design
 * of the same screen: it is the panel an engineer reads, with the engineering
 * wording of `src/copy/dashboard.ts`, and it reads the same node over
 * `/api/board`. Nothing on it is composed for the camera either.
 */
export default function AuditPage() {
  return (
    <div className="min-h-dvh">
      <LiveBoard />
    </div>
  );
}
