# syntax=docker/dockerfile:1

# =============================================================================
# BUCHHALTUNG - Production Docker Image
# State-of-the-art Multi-Stage Build with Security Best Practices
# =============================================================================

# -----------------------------------------------------------------------------
# Stage 1: Base - Common configuration
# -----------------------------------------------------------------------------
FROM node:22.23.5-trixie-slim AS base

# Install security updates and required packages
RUN apt-get update && apt-get upgrade -y && \
    apt-get install -y --no-install-recommends openssl dumb-init ca-certificates curl xz-utils && \
    apt-get clean && rm -rf /var/lib/apt/lists/*

# Use the signed Node.js patch release while its official container tag is pending.
# SHA-256 values come from the verified v22.24.0 SHASUMS256.txt.
ARG TARGETARCH
ENV NODE_VERSION=22.24.0
RUN set -eu; \
    case "$TARGETARCH" in \
      amd64) arch=x64; checksum=d97f6cf3dcda8aac8401ffc168b0e6b6debb387a10816752e40e4bc88de33fa2 ;; \
      arm64) arch=arm64; checksum=2c80687029b236cb3db838be270e061391b6cee0bf32ac9aa303a3f15c405152 ;; \
      *) exit 1 ;; \
    esac; \
    asset="node-v${NODE_VERSION}-linux-${arch}"; \
    archive="$(mktemp)"; \
    trap 'rm -f "$archive"' EXIT; \
    curl --fail --silent --show-error --proto '=https' --max-time 120 \
      "https://nodejs.org/dist/v${NODE_VERSION}/${asset}.tar.xz" -o "$archive"; \
    printf '%s  %s\n' "$checksum" "$archive" | sha256sum --check --strict; \
    tar -xJOf "$archive" "${asset}/bin/node" > /usr/local/bin/node; \
    test "$(node --version)" = "v${NODE_VERSION}"

WORKDIR /app

# Disable telemetry
ENV NEXT_TELEMETRY_DISABLED=1

# Build tooling is pinned separately from the Node distribution's bundled npm.
RUN npm install --global npm@12.2.3 && npm cache clean --force

# -----------------------------------------------------------------------------
# Stage 2: Dependencies - Install ALL dependencies for build
# -----------------------------------------------------------------------------
FROM base AS deps

# Set DATABASE_URL for Prisma generate (will be overridden at runtime)
ENV DATABASE_URL="file:/app/data/prod.db"

# Copy package files
COPY package.json package-lock.json* ./
COPY prisma ./prisma/

# Install ALL dependencies (including devDependencies for build)
RUN npm ci && \
    npx prisma generate && \
    npm cache clean --force

# Official validator assets are downloaded only while building the image.
# Runtime validation is strictly local and never uploads invoice documents.
FROM deps AS einvoice-assets
RUN apt-get update && apt-get install -y --no-install-recommends default-jdk-headless && \
    apt-get clean && rm -rf /var/lib/apt/lists/*
COPY scripts/einvoice-validation/install-runtime.mjs ./scripts/einvoice-validation/install-runtime.mjs
RUN node scripts/einvoice-validation/install-runtime.mjs /opt/bivaro/einvoice
COPY scripts/own-invoice-pdfa ./scripts/own-invoice-pdfa
COPY scripts/foreign-pdf/prepare-verifier-config.mjs ./scripts/foreign-pdf/prepare-verifier-config.mjs
RUN node scripts/own-invoice-pdfa/install-runtime.mjs /opt/verapdf
# Trusted compiler inputs must not inherit group-writable host checkout modes.
COPY --chmod=0644 scripts/foreign-pdf/prepare-verifier-adapter.mjs scripts/foreign-pdf/adapter-identity.mjs scripts/foreign-pdf/ForeignVerifierMain.java ./scripts/foreign-pdf/
RUN node scripts/foreign-pdf/prepare-verifier-adapter.mjs /opt/verapdf

# -----------------------------------------------------------------------------
# Stage 3: Builder - Build the application
# -----------------------------------------------------------------------------
FROM base AS builder

WORKDIR /app

# Set DATABASE_URL for Prisma (will be overridden at runtime)
ENV DATABASE_URL="file:/app/data/prod.db"

# Copy all dependencies from deps stage (including devDependencies)
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/prisma ./prisma

# Copy source code
COPY . .

# Compile exact parent launcher and trusted synthetic fixtures for the
# architecture-native runtime gate before build dependencies are pruned.
RUN node scripts/ai-pdf/build-native-smoke.mjs

# Build the application
RUN npm run build

# Prune devDependencies after build for smaller final image
RUN npm prune --omit=dev && \
    npx prisma generate

# -----------------------------------------------------------------------------
# Stage 4: Runner - Production runtime
# -----------------------------------------------------------------------------
FROM cgr.dev/chainguard/wolfi-base@sha256:f451ed0bb366a673c00f8c785c525714aee443096c7e2376b7b98aa0b74c88d7 AS runner

# Wolfi provides GNU libc for the same native Node and Prisma binaries.
# Install the full util-linux setpriv, including Landlock and seccomp support.
# Wolfi's base and OpenSSL 3.6 packages also depend on the 4.0 libraries.
RUN apk upgrade --no-cache && \
    apk add --no-cache ca-certificates dumb-init openssl-3.6 libstdc++ \
      'openssl-4.0-libcrypto>=4.0.4-r0' 'openssl-4.0-libssl>=4.0.4-r0' \
      openjdk-21-jre-headless java-common-jre posix-libc-utils \
      util-linux util-linux-misc setpriv && \
    ln -s java-21-openjdk /usr/lib/jvm/default-jvm && \
    test -x /usr/bin/java && \
    /usr/bin/setpriv --help | grep -q -- --landlock-access

# Start with the same official Node binary and exclude npm and yarn.
COPY --from=base /usr/local/bin/node /usr/local/bin/node

WORKDIR /app

# Environment configuration
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME="0.0.0.0"

# Create non-root user for security
RUN addgroup -g 1001 nodejs && adduser -D -H -u 1001 -G nodejs nextjs

# Create necessary directories with correct permissions
RUN mkdir -p /app/data /app/public/uploads /app/prisma && \
    chown -R nextjs:nodejs /app && \
    chmod 755 /app/data /app/public/uploads

# Copy built application from builder
COPY --from=builder --chown=nextjs:nodejs /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/prisma ./prisma
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
# PDF.js runs outside Next's app heap in a separately confined Node child.
# Copy the exact public runtime closure explicitly; never grant the child /app.
COPY --from=builder /app/scripts/ai-pdf ./scripts/ai-pdf
COPY --from=builder /app/node_modules/pdfjs-dist ./node_modules/pdfjs-dist
COPY --from=builder /app/node_modules/@napi-rs ./node_modules/@napi-rs
# Architecture-native policy DATA only. No PDFs or native syscall probes are
# executed while generating this filter, and no host security setting changes.
RUN sh scripts/ai-pdf/build-sandbox-filter.sh "scripts/ai-pdf/sandbox-$(node -p process.arch).bpf"

# Narrow foreign-PDF processing uses its own independently confined worker.
# Keep the exact CJS runtime closure, including pdf-lib's nested tslib copy.
COPY --from=builder /app/scripts/foreign-pdf ./scripts/foreign-pdf
COPY --from=builder /app/node_modules/pdf-lib ./node_modules/pdf-lib
COPY --from=builder /app/node_modules/@pdf-lib ./node_modules/@pdf-lib
COPY --from=builder /app/node_modules/pako ./node_modules/pako
COPY --from=builder /app/node_modules/tslib ./node_modules/tslib
COPY --from=builder /app/node_modules/sax ./node_modules/sax
RUN sh scripts/foreign-pdf/build-sandbox-filter.sh "scripts/foreign-pdf/sandbox-$(node -p process.arch).bpf"

# Read-only, original-hash-verified tools/rules; no external validation service.
COPY --from=einvoice-assets /opt/bivaro/einvoice /opt/bivaro/einvoice
COPY --from=einvoice-assets /opt/verapdf /opt/verapdf
# Runtime diagnostics and the explicit upgrade job are outside Next standalone
# tracing and must be present in the final image.
COPY --from=builder --chown=nextjs:nodejs /app/scripts/database-runtime.mjs ./scripts/database-runtime.mjs
COPY --from=builder --chown=nextjs:nodejs /app/scripts/upgrade-database.mjs ./scripts/upgrade-database.mjs
COPY --from=builder /app/scripts/container-healthcheck.mjs ./scripts/container-healthcheck.mjs

# Copy Prisma binaries and CLI (needed for migrations at runtime)
COPY --from=builder --chown=nextjs:nodejs /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=builder --chown=nextjs:nodejs /app/node_modules/@prisma ./node_modules/@prisma
COPY --from=builder --chown=nextjs:nodejs /app/node_modules/prisma ./node_modules/prisma
# The Prisma CLI is executed by docker-entrypoint.sh at runtime. Its package
# dependencies are not included by Next standalone tracing, so copy the
# runtime closure explicitly as well.
COPY --from=builder --chown=nextjs:nodejs /app/node_modules/effect ./node_modules/effect
COPY --from=builder --chown=nextjs:nodejs /app/node_modules/empathic ./node_modules/empathic
COPY --from=builder --chown=nextjs:nodejs /app/node_modules/fast-check ./node_modules/fast-check
COPY --from=builder --chown=nextjs:nodejs /app/node_modules/pure-rand ./node_modules/pure-rand
COPY --from=builder --chown=nextjs:nodejs /app/node_modules/deepmerge-ts ./node_modules/deepmerge-ts
COPY --from=builder --chown=nextjs:nodejs /app/node_modules/c12 ./node_modules/c12
COPY --from=builder --chown=nextjs:nodejs /app/node_modules/chokidar ./node_modules/chokidar
COPY --from=builder --chown=nextjs:nodejs /app/node_modules/readdirp ./node_modules/readdirp
COPY --from=builder --chown=nextjs:nodejs /app/node_modules/confbox ./node_modules/confbox
COPY --from=builder --chown=nextjs:nodejs /app/node_modules/defu ./node_modules/defu
COPY --from=builder --chown=nextjs:nodejs /app/node_modules/dotenv ./node_modules/dotenv
COPY --from=builder --chown=nextjs:nodejs /app/node_modules/exsolve ./node_modules/exsolve
COPY --from=builder --chown=nextjs:nodejs /app/node_modules/giget ./node_modules/giget
COPY --from=builder --chown=nextjs:nodejs /app/node_modules/citty ./node_modules/citty
COPY --from=builder --chown=nextjs:nodejs /app/node_modules/consola ./node_modules/consola
COPY --from=builder --chown=nextjs:nodejs /app/node_modules/node-fetch-native ./node_modules/node-fetch-native
COPY --from=builder --chown=nextjs:nodejs /app/node_modules/nypm ./node_modules/nypm
COPY --from=builder --chown=nextjs:nodejs /app/node_modules/pathe ./node_modules/pathe
COPY --from=builder --chown=nextjs:nodejs /app/node_modules/tinyexec ./node_modules/tinyexec
COPY --from=builder --chown=nextjs:nodejs /app/node_modules/jiti ./node_modules/jiti
COPY --from=builder --chown=nextjs:nodejs /app/node_modules/ohash ./node_modules/ohash
COPY --from=builder --chown=nextjs:nodejs /app/node_modules/perfect-debounce ./node_modules/perfect-debounce
COPY --from=builder --chown=nextjs:nodejs /app/node_modules/pkg-types ./node_modules/pkg-types
COPY --from=builder --chown=nextjs:nodejs /app/node_modules/rc9 ./node_modules/rc9
COPY --from=builder --chown=nextjs:nodejs /app/node_modules/destr ./node_modules/destr

# Copy runtime package metadata for module resolution and notices
COPY --from=builder --chown=nextjs:nodejs /app/package.json ./package.json

# Copy entrypoint script
COPY --chown=nextjs:nodejs docker-entrypoint.sh ./

# Fail the actual final image if a direct or transitive interpreter remains.
COPY --from=builder /app/scripts/assert-no-ghostscript.sh ./scripts/assert-no-ghostscript.sh
RUN sh scripts/assert-no-ghostscript.sh

# Switch to non-root user
USER nextjs

# Expose port
EXPOSE 3000

# Health check
HEALTHCHECK --interval=30s --timeout=10s --start-period=40s --retries=3 \
    CMD ["node", "/app/scripts/container-healthcheck.mjs"]

# Use dumb-init to handle signals properly (PID 1 problem)
ENTRYPOINT ["dumb-init", "--"]

# Start the application with entrypoint script
CMD ["sh", "docker-entrypoint.sh"]
