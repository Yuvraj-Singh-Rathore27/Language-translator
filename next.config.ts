import { networkInterfaces } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { NextConfig } from 'next';

// Phones in the hall open the dev server by this machine's Wi-Fi address; allow those origins
// (plus any listed in DEV_ORIGINS, e.g. a tunnel hostname) to load dev assets.
const lanAddresses = Object.values(networkInterfaces())
  .flat()
  .filter((a) => a && a.family === 'IPv4' && !a.internal)
  .map((a) => a!.address);
const extraDevOrigins = (process.env.DEV_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);

const nextConfig: NextConfig = {
  allowedDevOrigins: [...lanAddresses, ...extraDevOrigins],
  // Pin the project root so a lockfile in a parent folder isn't mistaken for a workspace root.
  turbopack: { root: path.dirname(fileURLToPath(import.meta.url)) },
  // These run in Node on the server only; keep them out of the bundles.
  serverExternalPackages: ['mysql2', 'bcryptjs', 'jsonwebtoken', '@anthropic-ai/sdk', 'openai'],
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          // Microphone only for this origin; nothing else needs camera or location.
          { key: 'Permissions-Policy', value: 'microphone=(self), camera=(), geolocation=()' },
        ],
      },
    ];
  },
};

export default nextConfig;
