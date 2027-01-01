# One image for the whole app: Fastify serves the API and the built frontend.
# Build from the repo root. Only the last stage ends up in the final image.

# ── Stage 1: build the frontend into static files ──
FROM node:26-slim AS frontend
WORKDIR /app/frontend
# Copy the package files first: Docker reuses the installed packages until these change.
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
# Vite writes these into the JavaScript at build time, so they can't be set when the container
# starts. All of them are public (visible in the browser): never add a secret here.
ARG VITE_SUPABASE_URL
ARG VITE_SUPABASE_PUBLISHABLE_KEY
ARG VITE_PDF_BUCKET=recallio
RUN test -n "$VITE_SUPABASE_URL" && test -n "$VITE_SUPABASE_PUBLISHABLE_KEY" \
  || (echo "Pass --build-arg VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY" && exit 1)
RUN npm run build

# ── Stage 2: compile the backend ──
FROM node:26-slim AS backend
WORKDIR /app/backend
COPY backend/package.json backend/package-lock.json ./
# npm ci also runs "prisma generate" (postinstall), which needs the schema.
COPY backend/prisma.config.ts ./
COPY backend/prisma ./prisma
RUN npm ci
COPY backend/ ./
RUN npm run build
# Drop TypeScript, Vitest and the Prisma CLI, which aren't needed at runtime.
RUN npm prune --omit=dev --ignore-scripts

# ── Stage 3: the image that runs ──
FROM node:26-slim
ENV NODE_ENV=production PORT=8080 STATIC_DIR=/app/public
WORKDIR /app
COPY --from=backend /app/backend/package.json ./
COPY --from=backend /app/backend/node_modules ./node_modules
COPY --from=backend /app/backend/dist ./dist
COPY --from=frontend /app/frontend/dist ./public
# Don't run as root.
USER node
EXPOSE 8080
# Secrets come in as environment variables when the container starts, never in the image.
CMD ["node", "dist/index.js"]
