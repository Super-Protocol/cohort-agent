import type { Decorator } from '@storybook/nextjs-vite';
import { expect } from 'storybook/test';

/** The narrowest viewport the dashboard is checked at. */
export const NARROW_WIDTH = 390;

/**
 * Wraps a story in a 390px probe. Paired with `expectNoOverflow`, this is how the
 * "nothing overflows at 390px" rule is enforced by the test run instead of by
 * someone remembering to drag a window.
 */
export const narrowViewport: Decorator = (Story) => (
  <div data-testid="narrow-probe" style={{ width: `${NARROW_WIDTH}px`, overflowX: 'hidden' }} className="bg-background">
    <Story />
  </div>
);

export async function expectNoOverflow({ canvasElement }: { canvasElement: HTMLElement }) {
  const probes = canvasElement.querySelectorAll<HTMLElement>('[data-testid="narrow-probe"]');
  expect(probes.length).toBeGreaterThan(0);
  for (const probe of probes) {
    expect(probe.scrollWidth).toBeLessThanOrEqual(probe.clientWidth);
  }
}

/**
 * Nothing in the scene falls outside the filmed frame, in either direction.
 *
 * `SceneFrame` is 1920×1080 and hides what does not fit, which is what the camera
 * does too: a panel that overflows it is not a panel somebody notices in review,
 * it is a panel that is cut off in the recording. Measured on the frame, because
 * the frame is the video.
 */
export async function expectFitsTheStage({ canvasElement }: { canvasElement: HTMLElement }) {
  const frame = canvasElement.querySelector<HTMLElement>('[data-testid="scene-frame"]');
  expect(frame).not.toBeNull();
  expect(frame?.scrollHeight ?? 0).toBeLessThanOrEqual(frame?.clientHeight ?? 0);
  expect(frame?.scrollWidth ?? 0).toBeLessThanOrEqual(frame?.clientWidth ?? 0);
}

/**
 * Nothing in this frame is cut off.
 *
 * Two things, measured on the composed screen rather than on a component:
 *
 *  - every panel that holds its own scroll — a perimeter's inside, the rail,
 *    the ten steps `verify` ran — shows all of it. A panel whose content
 *    outgrows it at a size the product is used at is the "cropped panel" the
 *    1440 contract forbids (SUP-1312 scope item 1, SUP-1337).
 *  - nothing is drawn outside the frame. A step list that spilled past its own
 *    card and under the viewport's edge is how `psi`, `model` and
 *    `laboratories` left the Receipts screen at 1440.
 *
 * A panel that is *meant* to scroll — 68 receipts, a 60-line policy file — is
 * named in `scrolls` and is checked for the other direction only: a sideways
 * scroll is never intended.
 */
export async function expectNothingCropped({
  canvasElement,
  scrolls = [],
}: {
  canvasElement: HTMLElement;
  /**
   * The panels whose length is the data's and not the design's, by `aria-label`
   * or, where they have none, by tag: 68 receipts and a 60-line policy file are
   * both longer than any frame and are *meant* to be scrolled.
   */
  scrolls?: string[];
}) {
  const frame = canvasElement.querySelector<HTMLElement>('[data-testid="frame"]');
  expect(frame).not.toBeNull();
  if (!frame) return;

  const panes = frame.querySelectorAll<HTMLElement>('*');
  const cropped: string[] = [];
  for (const pane of panes) {
    const style = getComputedStyle(pane);
    if (!/auto|scroll/.test(`${style.overflowX} ${style.overflowY}`)) continue;
    const name = pane.getAttribute('aria-label') ?? pane.tagName.toLowerCase();
    if (pane.scrollWidth > pane.clientWidth + 1) {
      cropped.push(`${name} is ${pane.scrollWidth}px wide in ${pane.clientWidth}px`);
    }
    if (scrolls.includes(name)) continue;
    if (pane.scrollHeight > pane.clientHeight + 1) {
      cropped.push(`${name} needs ${pane.scrollHeight}px and has ${pane.clientHeight}px`);
    }
  }
  expect(cropped).toEqual([]);

  const edge = frame.getBoundingClientRect();
  const outside: string[] = [];
  for (const element of frame.querySelectorAll<HTMLElement>('*')) {
    const box = element.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) continue;
    /* Content scrolled out of a pane is below that pane's edge by definition;
       what this looks for is content below the *frame's*. */
    if (element.parentElement?.closest('[style*="overflow"], .scroll-pane, [tabindex="0"]')) continue;
    if (box.bottom > edge.bottom + 1 || box.right > edge.right + 1) {
      outside.push(`${element.tagName.toLowerCase()}: ${(element.textContent ?? '').trim().slice(0, 40)}`);
    }
  }
  expect(outside).toEqual([]);
}
