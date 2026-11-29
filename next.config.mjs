/** @type {import('next').NextConfig} */
const cloudinaryCloudName = process.env.CLOUDINARY_CLOUD_NAME?.replace(/[^a-zA-Z0-9_-]/g, "");

const remotePatterns = [
  ...(process.env.NODE_ENV !== "production"
    ? [
        {
          protocol: "https",
          hostname: "localhost",
        },
      ]
    : []),
  {
    protocol: "https",
    hostname: "eaglegym.in",
  },
  {
    protocol: "https",
    hostname: "res.cloudinary.com",
    ...(cloudinaryCloudName ? { pathname: `/${cloudinaryCloudName}/**` } : {}),
  },
  {
    protocol: "https",
    hostname: "images.unsplash.com",
  },
  {
    protocol: "https",
    hostname: "lh3.googleusercontent.com",
  },
  {
    protocol: "https",
    hostname: "avatars.githubusercontent.com",
  },
];

const nextConfig = {
  // ═══════════════════════════════════════════════════════════════
  // 🦅 GymFlow SaaS — Next.js Configuration (ESM)
  // ═══════════════════════════════════════════════════════════════

  reactStrictMode: true,
  output: process.env.NEXT_OUTPUT_STANDALONE === "true" ? "standalone" : undefined,

  // Image optimization - tightened remotePatterns
  images: {
    remotePatterns,
    formats: ["image/webp", "image/avif"],
    deviceSizes: [640, 750, 828, 1080, 1200, 1920],
    imageSizes: [16, 32, 48, 64, 96, 128, 256],
    minimumCacheTTL: 3600,
  },

  // PWA / Manifest / Security Headers
  async headers() {
    const posthogHost = process.env.NEXT_PUBLIC_POSTHOG_HOST || "https://us.i.posthog.com";
    const connectSrc = [
      "'self'",
      "wss://ws-*.pusher.com",
      "https://*.pusher.com",
      "https://*.sentry.io",
      "https://*.ingest.sentry.io",
      "https://*.ingest.us.sentry.io",
      "https://api.razorpay.com",
      "https://lumberjack.razorpay.com",
      posthogHost,
    ].join(" ");

    const scriptSrc = [
      "'self'",
      "'unsafe-eval'",
      "'unsafe-inline'",
      "https://checkout.razorpay.com",
    ].join(" ");

    const frameSrc = ["'self'", "https://api.razorpay.com", "https://checkout.razorpay.com"].join(
      " ",
    );

    return [
      {
        source: "/manifest.json",
        headers: [
          {
            key: "Content-Type",
            value: "application/manifest+json",
          },
        ],
      },
      {
        source: "/:path*",
        headers: [
          {
            key: "X-DNS-Prefetch-Control",
            value: "on",
          },
          {
            key: "Strict-Transport-Security",
            value: "max-age=63072000; includeSubDomains; preload",
          },
          {
            key: "X-Frame-Options",
            value: "SAMEORIGIN",
          },
          {
            key: "X-Content-Type-Options",
            value: "nosniff",
          },
          {
            key: "Referrer-Policy",
            value: "origin-when-cross-origin",
          },
          {
            key: "Content-Security-Policy",
            value: `default-src 'self'; script-src ${scriptSrc}; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' blob: data: https://lh3.googleusercontent.com https://avatars.githubusercontent.com https://images.unsplash.com https://res.cloudinary.com; connect-src ${connectSrc}; frame-src ${frameSrc}; frame-ancestors 'self'; form-action 'self'; media-src 'self'; object-src 'none'; base-uri 'self'; report-uri /api/csp-report;`,
          },
          {
            key: "Permissions-Policy",
            value: "camera=(self), microphone=(), geolocation=(), interest-cohort=()",
          },
          {
            key: "X-XSS-Protection",
            value: "1; mode=block",
          },
        ],
      },
    ];
  },

  // Redirects
  async redirects() {
    return [
      {
        source: "/dashboard",
        destination: "/",
        permanent: true,
      },
    ];
  },

  // Webpack config for specific packages
  webpack: (config, { isServer }) => {
    if (!isServer) {
      config.resolve.fallback = {
        ...config.resolve.fallback,
        canvas: false,
        fs: false,
        path: false,
      };
    }

    return config;
  },

  // Merged experimental features - body limit 5MB + tree-shaken barrel imports
  experimental: {
    serverActions: {
      bodySizeLimit: "5mb",
    },
    optimizePackageImports: [
      "lucide-react",
      "recharts",
      "date-fns",
      "framer-motion",
      "@radix-ui/react-dialog",
      "@radix-ui/react-dropdown-menu",
      "@radix-ui/react-select",
      "@radix-ui/react-popover",
      "@radix-ui/react-tabs",
    ],
  },

  typedRoutes: true,
  poweredByHeader: false,
  compress: true,
  trailingSlash: false,
};

export default nextConfig;
