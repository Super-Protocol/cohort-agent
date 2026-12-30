import type { Decorator, Preview } from '@storybook/nextjs-vite';
import { IdentifierProvider } from '../src/components/primitives/Identifier';
import '../src/app/globals.css';

/**
 * Every story renders twice when the `theme` global is `both`: light above, dark
 * below, in one frame. A token with only a light value is a dark-mode bug that
 * ships silently, and the only reliable way to catch it is to look at both.
 */
const withThemes: Decorator = (Story, context) => {
  /**
   * The design check runs the whole set once per theme (`VITE_THEME=light`, then
   * `dark`), because rendering both at once puts two copies of every named region
   * in one document and axe is right to call that a duplicate landmark.
   */
  const forced = import.meta.env.VITE_THEME as 'light' | 'dark' | undefined;
  const theme = forced ?? (context.globals.theme as 'light' | 'dark' | 'both');
  const frames = theme === 'both' ? (['light', 'dark'] as const) : ([theme] as const);

  return (
    <div className="flex flex-col">
      {frames.map((frame) => (
        <div
          key={frame}
          /* Both classes are named rather than only `dark`: on a machine whose
             system asks for dark, the light frame would otherwise inherit the
             media default from the preview's own document (SUP-1343). */
          className={frame}
          data-theme={frame}
          style={{ background: 'var(--background)', color: 'var(--foreground)' }}
        >
          <IdentifierProvider>
            <div className="p-6">
              <Story />
            </div>
          </IdentifierProvider>
        </div>
      ))}
    </div>
  );
};

const preview: Preview = {
  parameters: {
    layout: 'fullscreen',
    controls: { expanded: true },
    a11y: { test: 'error' },
    backgrounds: { disable: true },
    docs: { codePanel: true },
  },
  globalTypes: {
    theme: {
      description: 'Light, dark, or both at once',
      toolbar: {
        title: 'Theme',
        icon: 'mirror',
        items: [
          { value: 'both', title: 'Light + dark' },
          { value: 'light', title: 'Light (filmed)' },
          { value: 'dark', title: 'Dark' },
        ],
        dynamicTitle: true,
      },
    },
  },
  initialGlobals: { theme: 'both' },
  decorators: [withThemes],
};

export default preview;
