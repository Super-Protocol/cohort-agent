import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // The dashboard is read-only and ships inside the attested image; no remote assets,
  // no telemetry, no fonts fetched at runtime (the recording must not depend on a CDN).
  images: { unoptimized: true },
};

export default nextConfig;
