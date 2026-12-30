import { type Browser, type BrowserContext, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { product } from '../src/copy/product';
import { type Stand, startStand } from './stand';

/**
 * Which palette a deployed node renders (SUP-1343).
 *
 * What was filed: the design system ships a full dark palette and the application
 * never selected it — `<html>` carried no class, no screen carried a control, and
 * `prefers-color-scheme` was not mapped to anything, so the dark half of the
 * system was unreachable in a deployment and existed only in Storybook.
 *
 * The fix is in CSS alone, and that is the thing worth holding: a theme chosen by
 * a script has to survive hydration, and one chosen by a media query has nothing
 * to survive. So this file asserts over the production server what a browser
 * resolves — which layer-2 block won — rather than what any class says.
 *
 * No video and no dwell: a regression test, not a scene.
 */
describe('the palette a node renders', () => {
  let stand: Stand;
  let browser: Browser;
  let light: BrowserContext;
  let dark: BrowserContext;

  beforeAll(async () => {
    stand = await startStand({ organizations: ['pharma', 'clinic'], viewer: 'pharma', subscribeTo: ['clinic'] });
    browser = await chromium.launch();
    const viewport = { width: 1280, height: 800 };
    light = await browser.newContext({ viewport, colorScheme: 'light' });
    dark = await browser.newContext({ viewport, colorScheme: 'dark' });
  }, 180_000);

  afterAll(async () => {
    await light?.close();
    await dark?.close();
    await browser?.close();
    await stand?.close();
  }, 120_000);

  /** The console rather than the Session Room: it is a document and it is drawn
   *  from this node's own signed pack, so it is on screen without a peer. */
  async function openConsole(context: BrowserContext): Promise<Page> {
    const page = await context.newPage();
    await page.goto(`${stand.url}/console`, { waitUntil: 'domcontentloaded' });
    await page.getByText(product.console.title, { exact: true }).first().waitFor({ timeout: 60_000 });
    return page;
  }

  /** What the browser resolved, read the way the cascade left it. */
  const resolved = (page: Page) =>
    page.evaluate(() => {
      const root = getComputedStyle(document.documentElement);
      const token = (name: string) => root.getPropertyValue(name).trim();
      return {
        /* The class nothing sets: the evidence that no script is involved. */
        htmlClass: document.documentElement.className,
        colorScheme: root.colorScheme,
        background: token('--background'),
        surface1: token('--surface-1'),
        darkBackground: token('--n-950'),
        lightBackground: token('--n-50'),
        darkSurface1: token('--n-900'),
        lightSurface1: token('--n-0'),
        bodyBackground: getComputedStyle(document.body).backgroundColor,
      };
    });

  it('renders dark when the reader’s system asks for it, with no class on <html>', async () => {
    const page = await openConsole(dark);
    const seen = await resolved(page);

    expect(seen.htmlClass).toBe('');
    expect(seen.colorScheme).toBe('dark');
    expect(seen.background).toBe(seen.darkBackground);
    expect(seen.surface1).toBe(seen.darkSurface1);
  });

  it('renders light when the reader’s system asks for light — the theme that gets filmed', async () => {
    const page = await openConsole(light);
    const seen = await resolved(page);

    expect(seen.colorScheme).toBe('light');
    expect(seen.background).toBe(seen.lightBackground);
    expect(seen.surface1).toBe(seen.lightSurface1);
  });

  it('paints the two differently, so the tokens are what the page is drawn from', async () => {
    const [onDark, onLight] = await Promise.all([openConsole(dark).then(resolved), openConsole(light).then(resolved)]);

    expect(onDark.bodyBackground).not.toBe(onLight.bodyBackground);
  });

  it('lets a page refuse the default: .light stays light, .dark goes dark', async () => {
    const onDark = await openConsole(dark);
    await onDark.evaluate(() => document.documentElement.classList.add('light'));
    const pinnedLight = await resolved(onDark);

    expect(pinnedLight.colorScheme).toBe('light');
    expect(pinnedLight.background).toBe(pinnedLight.lightBackground);

    const onLight = await openConsole(light);
    await onLight.evaluate(() => document.documentElement.classList.add('dark'));
    const pinnedDark = await resolved(onLight);

    expect(pinnedDark.colorScheme).toBe('dark');
    expect(pinnedDark.background).toBe(pinnedDark.darkBackground);
  });
});
