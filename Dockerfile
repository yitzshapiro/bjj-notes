# syntax=docker/dockerfile:1

FROM node:22-alpine AS base
# The lockfile is pnpm 10.x; pin the same major the repo declares in packageManager.
RUN npm install -g pnpm@10.12.1

FROM base AS deps
WORKDIR /app
COPY package.json pnpm-lock.yaml ./
# Next's standalone tracer cannot follow pnpm's symlinked .pnpm layout and drops
# transitive deps such as @swc/helpers, which crashes the runtime image on boot.
# A hoisted (flat) node_modules is the layout the tracer expects.
RUN printf 'node-linker=hoisted\n' > .npmrc && pnpm install --frozen-lockfile

FROM base AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# src/db/index.ts throws at module load when DATABASE_URL is unset, and
# `next build` evaluates route modules while collecting page data. neon() only
# parses the string, so this placeholder never opens a connection. The real
# value arrives at runtime from compose env_file.
ARG DATABASE_URL="postgres://build:build@build.example.neon.tech/build"
ENV DATABASE_URL=$DATABASE_URL
ENV NEXT_TELEMETRY_DISABLED=1
RUN pnpm build
RUN pnpm build:coach-vps

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME=0.0.0.0
ENV BJJ_COACH_DIR=/var/lib/bjj-notes/coach

RUN addgroup -g 1001 -S nodejs && adduser -S nextjs -u 1001 \
    && mkdir -p "$BJJ_COACH_DIR" \
    && chown 1001:1001 /var/lib/bjj-notes "$BJJ_COACH_DIR" \
    && chmod 0700 /var/lib/bjj-notes "$BJJ_COACH_DIR"

# Bundle the provisioning CLI separately so it can run as nextjs in the slim image.
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
COPY --from=builder --chown=nextjs:nodejs /app/public ./public
# COPY --chmod can apply the file mode to a newly created parent. Pre-create
# the directory so nextjs can traverse it while the receiver stays read-only.
RUN mkdir -p /app/scripts && chown 0:0 /app/scripts && chmod 0555 /app/scripts
COPY --from=builder --chown=0:0 --chmod=0444 /app/.next/coach-vps.cjs ./scripts/coach-vps.cjs

USER nextjs
RUN test -s /app/scripts/coach-vps.cjs && test -r /app/scripts/coach-vps.cjs \
    && node --check /app/scripts/coach-vps.cjs
EXPOSE 3000
CMD ["node", "server.js"]
