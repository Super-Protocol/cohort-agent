import { cn } from '@/lib/cn';

/**
 * The recording stage: a fixed 1920×1080 frame so a story is reviewed at exactly
 * the size it will be filmed at.
 *
 * It is a review wrapper, not a layout primitive — the board inside it is fluid and
 * is also checked at 390px, because a frame that only works at one size is a
 * picture, not an interface.
 */
export function SceneFrame({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <div className={cn('h-stage-h w-stage-w overflow-hidden bg-background text-foreground', className)}>{children}</div>
  );
}
