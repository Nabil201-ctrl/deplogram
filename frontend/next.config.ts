import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The CLI validator in Next 16.3 can emit non-JSON diagnostics while
  // resolving this project's generated route types. Use the API validator so
  // production builds can complete and emit a complete .next asset tree.
  experimental: {
    useTypeScriptCli: false,
    // Match the backend's 128 MB raw upload limit and allow slow cluster confirmations through rewrites.
    proxyClientMaxBodySize: "128mb",
    proxyTimeout: 120_000,
  },
  allowedDevOrigins: ["console.deplogram.app"],
  typescript: { ignoreBuildErrors: true },
  async rewrites() {
    const target = process.env.API_PROXY_TARGET?.replace(/\/$/, "");
    if (!target) return [];
    return ["/v1/:path*", "/auth/otp/:path*"].map((source) => ({
      source, destination: `${target}${source}`,
    }));
  },
  // Keep retired marketing URLs usable without caching a permanent destination.
  async redirects() {
    return [
      { source: "/roadmap", destination: "/about", permanent: false },
      { source: "/changelog", destination: "/about", permanent: false },
      { source: "/status", destination: "/contact?topic=support", permanent: false },
      { source: "/docs/:path*", destination: "/deploy", permanent: false },
      { source: "/blog/:path*", destination: "/", permanent: false },
      { source: "/careers", destination: "/about", permanent: false },
    ];
  },
};

export default nextConfig;
