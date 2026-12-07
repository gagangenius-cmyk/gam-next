import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV !== "production";

// Enforced now: directives that cannot break any feature but shut whole XSS / clickjacking classes
// (plugin objects, <base> hijacking, framing by other sites, forms posting credentials off-site).
const enforcedCsp = [
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  ...(isDev ? [] : ["upgrade-insecure-requests"]),
].join("; ");

// Report-only for now: the full allow-list (Pusher realtime, Unlayer email editor, Facebook SDK for WhatsApp
// sign-up, Vercel Blob uploads/previews). Watch the browser console / reports for violations, add any missing
// origin, then move this into `enforcedCsp`. Next's inline bootstrap scripts still need 'unsafe-inline' until the
// app adopts nonces.
const reportOnlyCsp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""} https://connect.facebook.net https://editor.unlayer.com`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "connect-src 'self' https://*.pusher.com wss://*.pusher.com https://*.public.blob.vercel-storage.com https://vercel.com https://*.facebook.com https://*.unlayer.com" + (isDev ? " ws:" : ""),
  "frame-src 'self' blob: https://*.public.blob.vercel-storage.com https://*.facebook.com https://*.unlayer.com",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
  "form-action 'self'",
].join("; ");

const nextConfig: NextConfig = {
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // Don't advertise the framework/version to scanners.
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(self), geolocation=(self)" },
          { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
          { key: "Content-Security-Policy", value: enforcedCsp },
          { key: "Content-Security-Policy-Report-Only", value: reportOnlyCsp },
        ],
      },
      {
        // API responses carry per-user CRM data; never let a browser, CDN or shared proxy keep a copy.
        // (Server-side unstable_cache is unaffected - this only governs HTTP caching of the response.)
        source: "/api/:path*",
        headers: [{ key: "Cache-Control", value: "no-store, max-age=0" }],
      },
    ];
  },
};

export default nextConfig;
