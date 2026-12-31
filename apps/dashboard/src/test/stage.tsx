/**
 * The frame a console screen is reviewed in.
 *
 * 1920×1080 is the recording and the desk; 1440×900 is the laptop the same
 * screens are used on. The frame **hides** what does not fit, exactly as both of
 * them do, and `expectNothingCropped` measures against this element — a panel
 * that overflows it is not a panel somebody notices in review, it is a panel
 * missing from the screen.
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
      {children}
    </div>
  );
}
