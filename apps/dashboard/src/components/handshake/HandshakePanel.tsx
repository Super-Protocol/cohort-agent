import { Eyebrow, PanelSubtitle, PanelTitle } from '@/components/primitives/Panel';
import { copy } from '@/copy/dashboard';
import { cn } from '@/lib/cn';
import type { PeerHandshake } from '@/lib/session';
import { PeerHandshakeCard } from './PeerHandshakeCard';

export interface HandshakePanelProps {
  peers: PeerHandshake[];
  className?: string;
}

/**
 * The main scene. Three peers side by side, each running the same four checks, so
 * the three outcomes are read as one mechanism producing three answers — not as
 * three different screens.
 *
 * At three peers the row is the right arrangement; beyond that it wraps rather
 * than compressing, because the four step rows must stay readable at camera
 * distance and a fourth column would start shortening them.
 */
export function HandshakePanel({ peers, className }: HandshakePanelProps) {
  return (
    <section className={cn('flex min-w-0 flex-col gap-4', className)} aria-labelledby="handshake-title">
      <div className="flex flex-col gap-1">
        <Eyebrow>{copy.handshake.title}</Eyebrow>
        <PanelTitle id="handshake-title" className="sr-only">
          {copy.handshake.title}
        </PanelTitle>
        <PanelSubtitle>{copy.handshake.subtitle}</PanelSubtitle>
      </div>

      {peers.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border-strong bg-surface-1 p-6 text-sm text-muted-foreground">
          {copy.handshake.waitingForPeers}
        </p>
      ) : (
        <div className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,22rem),1fr))] items-start gap-4">
          {peers.map((handshake) => (
            <PeerHandshakeCard key={handshake.peer.hostname} handshake={handshake} />
          ))}
        </div>
      )}
    </section>
  );
}
