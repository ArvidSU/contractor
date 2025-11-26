FROM node:iron-trixie-slim AS builder

WORKDIR /usr/src/app

COPY package*.json ./
RUN npm ci --production=false

COPY . ./
RUN npm run prisma:generate && npm run build

FROM node:iron-trixie-slim

WORKDIR /app

# Install curl for healthchecks
RUN apt-get update && apt-get install -y --no-install-recommends curl && rm -rf /var/lib/apt/lists/*

COPY --from=builder /usr/src/app/package*.json ./
COPY --from=builder /usr/src/app/node_modules ./node_modules
COPY --from=builder /usr/src/app/dist ./dist
COPY --from=builder /usr/src/app/prisma ./prisma
COPY --from=builder /usr/src/app/scripts ./scripts

RUN chmod +x ./scripts/docker-entrypoint.sh

# Create data directory for persistent SQLite database
RUN mkdir -p /app/data

ENV NODE_ENV=production
ENV DATABASE_URL=file:/app/data/contractor.db

# Default entrypoint runs MCP server (for Docker MCP Toolkit)
# Override with command to run web server: ["node", "dist/web/server.js"]
ENTRYPOINT ["./scripts/docker-entrypoint.sh"]
