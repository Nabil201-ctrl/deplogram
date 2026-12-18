import { withSentryConfig } from "@sentry/nextjs";

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  output: 'standalone',
  // Workspace installs may omit eslint; don't fail production builds on that.
  eslint: { ignoreDuringBuilds: true },
  // Shared workspace packages ship TypeScript source.
  transpilePackages: ["@nairacloud/ui", "@nairacloud/api-client"],
  // Required for instrumentation.ts on Next.js 14.x
  experimental: {
    instrumentationHook: true,
    // Phosphor ships one barrel of ~9k modules; without this every page compiles all of them.
    optimizePackageImports: ["@phosphor-icons/react", "@phosphor-icons/react/dist/ssr"],
  },
  async rewrites() {
    const apiUrl = process.env.API_URL || process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3000';
    return [{ source: "/v1/:path*", destination: `${apiUrl}/v1/:path*` }];
  },
  async headers() {
    const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3000';
    const wsUrl = process.env.NEXT_PUBLIC_WS_URL || 'http://localhost:3000';
    const wsSecure = wsUrl.replace(/^http:/, 'ws:').replace(/^https:/, 'wss:');
    // Next.js webpack HMR/eval needs unsafe-eval in development only.
    const scriptSrc =
      process.env.NODE_ENV === "production"
        ? "script-src 'self' 'unsafe-inline'"
        : "script-src 'self' 'unsafe-inline' 'unsafe-eval'";
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
          {
            key: "Content-Security-Policy",
            value: [
              "default-src 'self'",
              scriptSrc,
              "style-src 'self' 'unsafe-inline'",
              "img-src 'self' data:",
              `connect-src 'self' ${apiUrl} ${wsUrl} ${wsSecure} https://*.ingest.sentry.io https://*.ingest.us.sentry.io https: wss:`,
            ].join("; "),
          },
        ],
      },
    ];
  },
};

const sentryWebpackConfig = {
  org: "nnairacloud",
  project: "nairacloud-admin",
  authToken: process.env.SENTRY_AUTH_TOKEN,
  silent: !process.env.CI,
  widenClientFileUpload: true,
  disableLogger: true,
  tunnelRoute: "/monitoring",
  automaticVercelMonitors: false,
};

// Sentry release upload requires a valid org/project/auth token. When
// misconfigured it fails the entire build; ship without it until fixed.
const hasSentry = false;

export default hasSentry
  ? withSentryConfig(nextConfig, sentryWebpackConfig)
  : nextConfig;
