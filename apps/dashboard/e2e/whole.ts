import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

import type { Page } from 'playwright';
import { expect } from 'vitest';

/**
 * Every screen whole, at both sizes the product is used at (SUP-1337, SUP-1354).
 *
 * `screens-whole.spec.ts` measured the four screens of the product surface and
 * held these two functions privately; SUP-1405 added three console screens that
 * have to meet the same bar, and a second copy of the measurement would have been
 * two definitions of "cropped" on one product. So it is one module, used by both
 * suites.
 *
 * What it measures is three different failures a screenshot review misses:
 *
 * - **cropped** — a scroll region with more inside it than it shows, and nothing
 *   a still frame shows to say so. A pane whose length is the *session's* and not
 *   the design's is allowed to be longer than the frame, named in `scrolls`, as
 *   long as it draws a track;
 * - **outside the frame** — words drawn past the viewport, which at 1440 is how
 *   the Session Room lost the four check labels;
 * - **overprinted** — words drawn on top of other words, which is as unreadable
 *   as a cropped panel and does not show up in a DOM assertion at all.
 *
 * At 1920 × 1080, the frame the film is cut from, and at 1440 × 900, the frame
 * most people open it on.
 */

/** The two frames the product is used at: the recording's, and a laptop's. */
export const FRAMES = [
  { width: 1920, height: 1080 },
  { width: 1440, height: 900 },
] as const;

export interface Measurement {
  documentOverflowPx: number;
  croppedPanels: string[];
  outsideTheFrame: string[];
  overprinted: string[];
}

/**
 * Nothing cut off, nothing outside the frame, nothing over anything else —
 * and a screenshot of it.
 *
 * `scrolls` names the panes on this screen whose length is the session's and
 * not the design's; every one of them still has to draw something a still
 * frame shows. A perimeter is never one of them (CTO, 2026-12-30).
 */
export async function expectWhole(page: Page, results: string, file: string, scrolls: string[] = []): Promise<void> {
  mkdirSync(results, { recursive: true });
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(results, `${file}.png`) });
  const measured = await measure(page, scrolls);
  expect(`${file}: ${JSON.stringify(measured.croppedPanels)}`).toBe(`${file}: []`);
  expect(`${file}: ${JSON.stringify(measured.outsideTheFrame)}`).toBe(`${file}: []`);
  expect(`${file}: ${JSON.stringify(measured.overprinted)}`).toBe(`${file}: []`);
  expect(measured.documentOverflowPx).toBe(0);
}

/** The same four numbers, without asserting on them. */
export async function measure(page: Page, scrolls: string[] = []): Promise<Measurement> {
  return await page.evaluate((allowed) => {
    const root = document.documentElement;
    const cropped: string[] = [];
    const outside: string[] = [];
    const words: { name: string; top: number; bottom: number; left: number; right: number }[] = [];
    for (const element of Array.from(document.querySelectorAll('*'))) {
      const node = element as HTMLElement;
      const box = node.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue;
      /* A visually hidden label is a 1×1 box with a sentence in it, which is
         what it is for. */
      if (node.classList.contains('sr-only')) continue;
      const style = getComputedStyle(node);
      const label = node.getAttribute('aria-label') ?? node.tagName.toLowerCase();
      /* `auto` and `scroll` only. A box that clips with an ellipsis has said
         so — `truncate` is a visible mark that the string continues, and the
         rail's span names carry one on purpose — while a scroll region with
         more inside it than it shows is the panel this frame is missing. */
      if (/auto|scroll/.test(`${style.overflowX} ${style.overflowY}`)) {
        if (node.scrollWidth > node.clientWidth + 1) {
          cropped.push(`${label} is ${node.scrollWidth}px wide in ${node.clientWidth}px`);
        }
        if (node.scrollHeight > node.clientHeight + 1) {
          const hidden = node.scrollHeight - node.clientHeight;
          /* What a still frame shows: a `.scroll-shade` paints gradients into
             the pane's own background, a classic scrollbar takes width out of
             it, and Chromium's overlay scrollbar does neither. */
          const saysSo =
            style.backgroundImage.includes('gradient') ||
            node.offsetWidth - node.clientWidth >= 1 ||
            node.offsetHeight - node.clientHeight >= 1;
          if (!allowed.includes(label)) {
            cropped.push(`${label} hides ${hidden}px and is not one of the panes allowed to`);
          } else if (!saysSo) {
            cropped.push(`${label} hides ${hidden}px and draws nothing a still frame shows`);
          }
        }
      }
      const text = (node.textContent ?? '').trim();
      if (node.childElementCount !== 0 || text === '') continue;
      const pane = node.parentElement?.closest('.scroll-pane') as HTMLElement | null | undefined;
      if (pane === null || pane === undefined) {
        if (box.bottom > root.clientHeight + 1 || box.right > root.clientWidth + 1) {
          outside.push(`${label}: ${text.slice(0, 50)}`);
        }
        words.push({ name: text.slice(0, 30), top: box.top, bottom: box.bottom, left: box.left, right: box.right });
        continue;
      }
      /* A line of a policy file that has been scrolled past is not on the
         screen at all; what is on the screen is the part the pane shows. */
      const edge = pane.getBoundingClientRect();
      const top = Math.max(box.top, edge.top);
      const bottom = Math.min(box.bottom, edge.bottom);
      const left = Math.max(box.left, edge.left);
      const right = Math.min(box.right, edge.right);
      if (bottom - top < 1 || right - left < 1) continue;
      words.push({ name: text.slice(0, 30), top, bottom, left, right });
    }

    /* Nothing is drawn on top of anything else that carries words: a channel
       label over a peer's own name is as unreadable as a cropped one. */
    const overprinted: string[] = [];
    for (let i = 0; i < words.length; i += 1) {
      for (let j = i + 1; j < words.length; j += 1) {
        const a = words[i];
        const b = words[j];
        if (a === undefined || b === undefined) continue;
        const across = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const down = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (across > 2 && down > 2) overprinted.push(`"${a.name}" over "${b.name}"`);
      }
    }

    return {
      documentOverflowPx: root.scrollWidth - root.clientWidth,
      croppedPanels: [...new Set(cropped)],
      outsideTheFrame: [...new Set(outside)],
      overprinted: [...new Set(overprinted)],
    };
  }, scrolls);
}
