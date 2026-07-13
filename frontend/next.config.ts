import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Transpile the shared workspace package
  transpilePackages: ["@civicgrid/shared"],
  experimental: {
    // Enable React 19 server components
    reactCompiler: false,
  },
};

export default nextConfig;
