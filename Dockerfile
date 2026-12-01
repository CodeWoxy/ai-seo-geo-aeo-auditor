# Base image matches pinned playwright version in package.json (1.49.1)
# Includes Chromium and all required system libraries.
FROM mcr.microsoft.com/playwright:v1.49.1-noble

WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

# 1) Install all dependencies (force --include=dev so build tools install even if Coolify sets NODE_ENV=production)
COPY package.json package-lock.json ./
RUN npm ci --include=dev

# 2) Copy source & build production Next.js app (consume NEXT_PUBLIC_SITE_URL for canonical/og:image)
ARG NEXT_PUBLIC_SITE_URL=http://127.0.0.1:3000
ENV NEXT_PUBLIC_SITE_URL=${NEXT_PUBLIC_SITE_URL}
COPY . .
RUN mkdir -p /app/data && npm run build

# 3) Prune devDependencies for a leaner runtime layer
RUN npm prune --omit=dev

ENV NODE_ENV=production
ENV PORT=3000
ENV DATABASE_PATH=/app/data/seo-auditor.db
EXPOSE 3000

CMD ["npm", "run", "start"]
