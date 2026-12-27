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
