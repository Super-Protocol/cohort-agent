import type { Decorator } from '@storybook/nextjs-vite';
import { expect } from 'storybook/test';

/** The narrowest viewport the dashboard is checked at. */
export const NARROW_WIDTH = 390;

/** Below this, a truncated line is a fragment rather than a summary: 3rem. */
const ELLIPSIS_FLOOR = 48;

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
 * Nothing in this frame is cut off, outside it, or over anything else.
 *
 * Measured on the composed screen rather than on a component, because all four
 * are properties of the composition:
 *
 *  - **a pane may hide content only if it is one of the few whose length is the
 *    session's and not the design's** — 300 receipts, the open receipt, a
 *    60-line policy file, the console page itself — and only if it *draws*
 *    something a still frame shows, which is what `.scroll-shade` paints and a
 *    reserved scrollbar gutter reserves. Everything else, a perimeter's inside
 *    above all, has to fit: a scrolling perimeter is indistinguishable from a
 *    cropped one on the frames this suite screenshots (CTO, 2026-12-30), which
 *    is why the exemption is a list of names rather than a CSS class.
 *  - **nothing scrolls sideways, ever.** A line that runs past the right edge
 *    is a cropped frame on camera, whatever affordance it has.
 *  - **nothing is drawn outside the frame.** A step list that spilled past its
 *    own card and under the viewport's edge is how `psi`, `model` and
 *    `laboratories` left the Receipts screen at 1440.
 *  - **nothing is drawn on top of anything else that carries words.** A channel
 *    label over a peer's own name is as unreadable as a cropped one.
 */
export async function expectNothingCropped({
  canvasElement,
  scrolls = [],
}: {
  canvasElement: HTMLElement;
  /**
   * The panes whose length is the data's and not the design's, by `aria-label`
   * or, where they have none, by tag. A perimeter is never one of them.
   */
  scrolls?: string[];
}) {
  const frame = canvasElement.querySelector<HTMLElement>('[data-testid="frame"]');
  expect(frame).not.toBeNull();
  if (!frame) return;

  const cropped: string[] = [];
  for (const pane of frame.querySelectorAll<HTMLElement>('*')) {
    const style = getComputedStyle(pane);
    const name = pane.getAttribute('aria-label') ?? pane.tagName.toLowerCase();
    /* An ellipsis is a visible mark that a string continues, and a line that
       ends in one is a summary. A line that has room for three characters of
       it is a fragment: `CohortCriteria W…` is not the sentence it stands for,
       and a slot that narrow should drop its text rather than tease it
       (CTO, 2026-12-30). `ELLIPSIS_FLOOR` is where the one becomes the other. */
    if (style.textOverflow === 'ellipsis' && pane.scrollWidth > pane.clientWidth + 1) {
      if (pane.clientWidth < ELLIPSIS_FLOOR) {
        cropped.push(`"${(pane.textContent ?? '').trim().slice(0, 30)}" has ${pane.clientWidth}px to say it in`);
      }
    }
    if (!/auto|scroll/.test(`${style.overflowX} ${style.overflowY}`)) continue;
    if (pane.scrollWidth > pane.clientWidth + 1) {
      cropped.push(`${name} is ${pane.scrollWidth}px wide in ${pane.clientWidth}px`);
    }
    if (pane.scrollHeight <= pane.clientHeight + 1) continue;
    const hidden = pane.scrollHeight - pane.clientHeight;
    if (!scrolls.includes(name)) {
      cropped.push(`${name} hides ${hidden}px and is not one of the panes allowed to`);
    } else if (!saysSo(pane, style)) {
      cropped.push(`${name} hides ${hidden}px and draws nothing a still frame shows`);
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
    /* Content inside a closed `<details>` is not on the screen, and Chromium
       keeps reporting the box it had before the disclosure closed — which makes
       a summary's hidden body overlap whatever follows it (SUP-1377). A frame
       shows the summary; the body is one click away and measured when it is. */
    const closed = element.closest('details:not([open])') !== null && element.closest('summary') === null;
    if (!closed && element.childElementCount === 0 && text !== '' && !element.classList.contains('sr-only')) {
      /* A line of a policy file that has been scrolled past is not on the
         screen at all; what is on the screen is the part of it the pane shows. */
      const visible = pane === null || pane === undefined ? box : clip(box, pane.getBoundingClientRect());
      if (visible !== null) words.push({ name: text.slice(0, 30), box: visible });
    }
  }
  expect(outside).toEqual([]);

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

/**
 * Whether a pane that hides content draws anything a still frame shows.
 *
 * Measured on what is rendered, not on a class: a `.scroll-shade` paints
 * gradients into the pane's own background, and a classic scrollbar takes real
 * width out of it. Chromium's overlay scrollbar does neither — it appears while
 * the pointer moves and is on no screenshot — so a pane that relies on it is
 * cropped as far as a reader of the frame is concerned.
 */
function saysSo(pane: HTMLElement, style: CSSStyleDeclaration): boolean {
  if (style.backgroundImage.includes('gradient')) return true;
  return pane.offsetWidth - pane.clientWidth >= 1 || pane.offsetHeight - pane.clientHeight >= 1;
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
