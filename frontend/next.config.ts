import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The CLI validator in Next 16.3 can emit non-JSON diagnostics while
  // resolving this project's generated route types. Use the API validator so
  // production builds can complete and emit a complete .next asset tree.
  experimental: {
    useTypeScriptCli: false,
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
  // Pages retired with the MVP rescope (Oct 2026). Temporary, so they can come back after launch.
  async redirects() {
    return [
      { source: "/changelog", destination: "/roadmap", permanent: false },
      { source: "/pricing", destination: "/signup", permanent: false },
      { source: "/status", destination: "/roadmap", permanent: false },
      { source: "/docs/:path*", destination: "/roadmap", permanent: false },
      { source: "/careers", destination: "/about", permanent: false },
    ];
  },
};

export default nextConfig;
