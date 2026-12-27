import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  /*
   * A self-contained server for the image (ADR-007): `next build` traces what the
   * app actually imports and writes it next to the server, so the runtime stage
   * copies one directory and installs nothing. The trace root is the workspace
   * root because the app imports a workspace package — `@cohort-agent/schemas`,
   * which is the published shape of what a node serves — and tracing from the app
   * directory alone would follow the symlink out of the traced tree.
   */
  output: 'standalone',
  outputFileTracingRoot: join(dirname(fileURLToPath(import.meta.url)), '../..'),
  // The dashboard is read-only and ships inside the attested image; no remote assets,
  // no telemetry, no fonts fetched at runtime (the recording must not depend on a CDN).
  images: { unoptimized: true },
};

export default nextConfig;
