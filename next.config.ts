import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // No page is ever shown inside another site's frame, so no one can lay a fake page over the
  // OAuth consent page's Approve button (clickjacking).
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
          { key: "X-Frame-Options", value: "DENY" },
        ],
      },
    ];
  },
};

export default nextConfig;
