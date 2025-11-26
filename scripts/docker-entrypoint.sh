#!/bin/sh
set -euo pipefail

: "Initialize required env vars"
DATABASE_URL="${DATABASE_URL:-file:/app/data/contractor.db}"
export DATABASE_URL

# All output must go to stderr to avoid corrupting JSON-RPC over stdio
printf "Running Prisma migrations (DATABASE_URL=%s)...\n" "$DATABASE_URL" >&2
npm run prisma:generate --if-present >&2 2>&1
npm run prisma:push --if-present >&2 2>&1

# If a command is passed (e.g., "node dist/web/server.js"), run it instead of MCP server
if [ $# -gt 0 ]; then
    printf "Running custom command: %s\n" "$*" >&2
    exec "$@"
fi

# Default: start MCP server
printf "Starting Contractor MCP server...\n" >&2
exec node dist/index.js
