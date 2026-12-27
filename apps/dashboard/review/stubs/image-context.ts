/**
 * Stub for Storybook's `sb-original/image-context`, a virtual module the Next.js
 * framework package resolves inside Storybook. The review build is a plain Vite
 * build and has to supply it; the dashboard renders no images, so an empty context
 * is the whole implementation.
 */
import { createContext } from 'react';

export const ImageContext = createContext<Record<string, unknown>>({});
