import { LiveSessionRoom } from '@/components/product/LiveSessionRoom';

/**
 * The Session Room — the screen a person lands on and the screen that is filmed.
 *
 * Live and read-only: it subscribes to `/api/product`, which reads this node's
 * session and receipts and the public status of the other organizations in it.
 * There is no fixture import here — `src/fixtures/` is for the stories and the
 * design check, and nothing in a deployment renders it.
 *
 * The audit board this replaced is still served, at `/audit`.
 */
export default function Page() {
  return (
    <div className="h-dvh min-h-dvh">
      <LiveSessionRoom />
    </div>
  );
}
