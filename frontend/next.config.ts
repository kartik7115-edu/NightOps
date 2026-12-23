import type { NextConfig } from "next";
import { fileURLToPath } from "node:url";

// The repository root (C:\Projects\NightShift-Prep) has its own package-lock.json, required by Omega/M0.
// Pin both roots to this frontend directory so Next.js does not infer the workspace root from that lockfile.
const frontendRoot = fileURLToPath(new URL(".", import.meta.url));

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  turbopack: { root: frontendRoot },
  outputFileTracingRoot: frontendRoot,
};

export default nextConfig;
