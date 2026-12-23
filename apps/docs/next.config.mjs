import { PHASE_PRODUCTION_SERVER } from 'next/constants.js';

/** @type {import('next').NextConfig} */
const config = {
  reactStrictMode: true,
};

/**
 * Fumadocs generates `.source` and compiles MDX at build time. `next start` serves that
 * build, so the production server skips the generator and runs on a read-only root.
 */
export default async function nextConfig(phase) {
  if (phase === PHASE_PRODUCTION_SERVER) return config;
  const { createMDX } = await import('fumadocs-mdx/next');
  return createMDX()(config);
}