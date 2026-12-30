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
  const words: { name: string; box: DOMRect }[] = [];
  for (const element of frame.querySelectorAll<HTMLElement>('*')) {
    const box = element.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) continue;
    const pane = element.parentElement?.closest<HTMLElement>('.scroll-pane');
    /* Content scrolled out of a pane is below that pane's edge by definition;
       what this looks for is content below the *frame's*. */
    if (pane === null || pane === undefined) {
      if (box.bottom > edge.bottom + 1 || box.right > edge.right + 1) {
        outside.push(`${element.tagName.toLowerCase()}: ${(element.textContent ?? '').trim().slice(0, 40)}`);
      }
    }
    const text = (element.textContent ?? '').trim();
    if (element.childElementCount === 0 && text !== '' && !element.classList.contains('sr-only')) {
      /* A line of a policy file that has been scrolled past is not on the
         screen at all; what is on the screen is the part of it the pane shows. */
      const visible = pane === null || pane === undefined ? box : clip(box, pane.getBoundingClientRect());
      if (visible !== null) words.push({ name: text.slice(0, 30), box: visible });
    }
  }
  expect(outside).toEqual([]);

  /* Nothing is drawn on top of anything else that carries words. A channel's
     label pill sitting on a peer's name is as unreadable as a cropped one, and
     the acceptance for this frame names both (CTO, 2026-12-30). */
  const overprinted: string[] = [];
  for (let i = 0; i < words.length; i += 1) {
    for (let j = i + 1; j < words.length; j += 1) {
      const a = words[i];
      const b = words[j];
      if (a === undefined || b === undefined) continue;
      const across = Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left);
      const down = Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top);
      if (across > 2 && down > 2) overprinted.push(`"${a.name}" over "${b.name}"`);
    }
  }
  expect(overprinted).toEqual([]);
}

/** The part of `box` that `pane` actually shows, or `null` if none of it. */
function clip(box: DOMRect, pane: DOMRect): DOMRect | null {
  const top = Math.max(box.top, pane.top);
  const bottom = Math.min(box.bottom, pane.bottom);
  const left = Math.max(box.left, pane.left);
  const right = Math.min(box.right, pane.right);
  if (bottom - top < 1 || right - left < 1) return null;
  return new DOMRect(left, top, right - left, bottom - top);
}
