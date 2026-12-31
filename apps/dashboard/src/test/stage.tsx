/**
 * The frame a console screen is reviewed in.
 *
 * 1920×1080 is the recording and the desk; 1440×900 is the laptop the same
 * screens are used on. The frame **hides** what does not fit, exactly as both of
 * them do, and `expectNothingCropped` measures against this element — a panel
 * that overflows it is not a panel somebody notices in review, it is a panel
 * missing from the screen.
 *
 * The inner grid is what makes that measurement mean anything. A console page is
 * a column that scrolls inside a frame of a definite height, so it needs a parent
 * with one: `grid-rows-[minmax(0,1fr)]` gives the page exactly the frame's height
 * and lets it shrink below its content, which is what `min-h-0` and
 * `overflow-y-auto` need to do their job. Without it every page is as tall as its
 * content, nothing ever scrolls, and the check reports the whole screen as
 * hanging out of the frame — which is true, and useless.
 */
export function Stage({
  children,
  width = 1920,
  height = 1080,
}: {
  children: React.ReactNode;
  width?: number;
  height?: number;
}) {
  return (
    <div data-testid="frame" style={{ width, height }} className="overflow-hidden rounded-xl border border-border">
      <div className="grid h-full min-h-0 grid-rows-[minmax(0,1fr)] bg-background">{children}</div>
    </div>
  );
}
