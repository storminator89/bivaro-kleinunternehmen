import type { NextConfig } from "next";
import { DOCUMENT_CONTENT_SECURITY_POLICY } from './lib/content-security-policy';

/**
 * Baseline security headers applied to every response.
 *
 * X-XSS-Protection is deliberately omitted: it is deprecated and modern
 * browsers (Chromium, Firefox) either ignore it or do not implement it.
 * OWASP recommends not setting it.
 */
const BASE_SECURITY_HEADERS = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=()",
  },
];

/**
 * Same as the baseline, but with X-Frame-Options relaxed to SAMEORIGIN
 * for routes that must be embeddable in same-origin <iframe> elements
 * (PDF preview dialogs, logo previews, …).
 */
const IFRAME_ALLOWED_HEADERS = BASE_SECURITY_HEADERS.map((h) =>
  h.key === "X-Frame-Options" ? { ...h, value: "SAMEORIGIN" } : h,
);

const PDF_LIB_RUNTIME_FILES = [
  './node_modules/pdf-lib/**/*', './node_modules/@pdf-lib/**/*',
  './node_modules/pako/**/*', './node_modules/tslib/**/*',
];
const EMBEDDED_INVOICE_WORKER_FILES = [
  './scripts/foreign-pdf/extract-invoice-xml.mjs', ...PDF_LIB_RUNTIME_FILES,
];

const nextConfig: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  // The receipt renderer is a separate Node process, never an app-heap or
  // browser import. Trace its exact public runtime assets for standalone use.
  serverExternalPackages: ['pdfkit', 'fontkit', 'pdfjs-dist', '@napi-rs/canvas'],
  outputFileTracingIncludes: {
    '/api/pdfa3': [
      './scripts/foreign-pdf/*.mjs',
      './scripts/foreign-pdf/*.bpf',
      ...PDF_LIB_RUNTIME_FILES,
      './node_modules/sax/**/*',
    ],
    '/api/invoices/upload': EMBEDDED_INVOICE_WORKER_FILES,
    '/api/v1/invoices/upload': EMBEDDED_INVOICE_WORKER_FILES,
    '/api/purchase-documents{,/**}': EMBEDDED_INVOICE_WORKER_FILES,
    '/api/invoices/render': [
      './node_modules/pdfkit/js/data/**/*',
      './node_modules/pdfkit/js/standard-fonts/**/*',
      './public/fonts/invoice/**/*',
    ],
    '/*': [
      './scripts/ai-pdf/render.mjs',
      './scripts/ai-pdf/sandbox-*.bpf',
      './node_modules/pdfjs-dist/**/*',
      './node_modules/@napi-rs/canvas/**/*',
      './node_modules/@napi-rs/canvas-linux-*-gnu/**/*',
    ],
  },
  async headers() {
    // Next.js evaluates rules in declaration order and later rules override
    // earlier ones for the same header key on overlapping paths. Therefore
    // we declare the global baseline FIRST, then iframe-relaxed overrides.
    return [
      {
        source: "/(.*)",
        headers: BASE_SECURITY_HEADERS,
      },
      {
        source: "/api/:path*",
        headers: [
          { key: 'Cache-Control', value: 'private, no-store' },
          { key: 'Content-Security-Policy', value: DOCUMENT_CONTENT_SECURITY_POLICY },
        ],
      },
      {
        source: "/api/invoices/download",
        headers: IFRAME_ALLOWED_HEADERS,
      },
      {
        source: "/api/invoices/viewer",
        headers: IFRAME_ALLOWED_HEADERS,
      },
      {
        source: "/api/quotes/download",
        headers: IFRAME_ALLOWED_HEADERS,
      },
      {
        source: "/api/expenses/download",
        headers: IFRAME_ALLOWED_HEADERS,
      },
      {
        source: "/api/files/:path*",
        headers: IFRAME_ALLOWED_HEADERS,
      },
    ];
  },
};

export default nextConfig;
