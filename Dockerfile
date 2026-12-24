# =============================================================================
# MICCI The Shop Empire — Dockerfile Multi-Stage Endurecido (Node.js 22 Alpine)
# =============================================================================

FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci; else npm install; fi

COPY index.html admin.html vite.config.ts tsconfig.json server.ts ./
COPY css ./css
COPY js ./js
COPY public ./public
COPY server ./server

RUN npm run build

# -----------------------------------------------------------------------------
# Etapa de Producción (solo dependencias de runtime + usuario no-root)
# -----------------------------------------------------------------------------
FROM node:22-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000

RUN addgroup -S micci && adduser -S -G micci micci

COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci --omit=dev; else npm install --omit=dev; fi \
  && npm cache clean --force

COPY --from=builder --chown=micci:micci /app/dist ./dist
COPY --from=builder --chown=micci:micci /app/server.ts ./server.ts
COPY --from=builder --chown=micci:micci /app/server ./server
COPY --from=builder --chown=micci:micci /app/js/core.js ./js/core.js
COPY --from=builder --chown=micci:micci /app/public ./public

USER micci
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD sh -c 'wget -qO- "http://127.0.0.1:${PORT:-3000}/api/health" || exit 1'

CMD ["npx", "tsx", "server.ts"]
