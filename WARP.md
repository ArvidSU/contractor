# WARP.md

This file provides guidance to WARP (warp.dev) when working with code in this repository.

## Project Overview

Contractor is a deterministic task contract MCP server that enforces human-in-the-loop validation for agent tasks. The core principle: agents propose tasks with validators, humans approve them (locking the validators), then agents execute and the server validates completion deterministically in Docker containers.

This makes agent execution behave like CI for individual tasks—auditable, reproducible, and cheat-resistant.

## Development Commands

### Build & Setup
```bash
# Install dependencies
npm install

# Generate Prisma client (required before building)
npx prisma generate

# Build TypeScript
npm run build

# Full build including Prisma and HTML assets
npm run build && npm run prisma:generate
```

### Running the Server
```bash
# Run MCP server (stdio transport)
npm start

# Run web UI server
npm run web
```

### Docker Operations
```bash
# Build Docker image
docker build -t contractor:latest .

# Run with Docker Compose (web UI)
docker-compose up -d

# View logs
docker-compose logs -f web
```

### Database Operations
```bash
# Generate Prisma client
npm run prisma:generate

# Push schema changes to database
npm run prisma:push
```

## Architecture

### Core Components

**1. MCP Server (`src/server.ts`)**
- Exposes task management tools via Model Context Protocol
- Runs on stdio transport (JSON-RPC)
- Entry point: `ContractorServer` class
- Tools: `task_propose`, `task_approve`, `task_validate`, `task_list`, `task_get`

**2. Task Manager (`src/managers/TaskManager.ts`)**
- CRUD operations for tasks using Prisma
- Manages task state transitions: `draft → approved → in_progress → passed/failed`
- Manages validator state: `draft → locked`
- Handles validation history and audit trail

**3. Validation Runner (`src/managers/ValidationRunner.ts`)**
- Executes validations inside isolated Docker containers
- Supports 4 validation types:
  - `command`: Run shell commands (exit code 0 = pass)
  - `file_assert`: Check file existence, content, checksums, regex patterns
  - `test_suite`: Run pytest, jest, or mocha tests
  - `http`: HTTP requests with status/schema validation
- Each validation runs in a fresh container with workspace mounted at `/workspace`

**4. Database Layer (`prisma/schema.prisma`)**
- SQLite database with Prisma ORM
- Tables: `Task`, `ValidationHistory`, `ValidationResult`
- File-based storage at `file:/app/data/contractor.db` (in Docker)

### Task Lifecycle & State Machine

**Task States:**
- `draft`: Proposed but not approved—validator can be modified
- `approved`: Validator locked, ready for execution
- `in_progress`: First validation attempted
- `passed`: Validation succeeded
- `failed`: Validation failed

**Validator States:**
- `draft`: Can be modified by agent
- `locked`: Cannot be modified (requires human approval for changes)

**Critical Rule:** Only the server can mark tasks as passed/failed after human approval. Agents cannot self-certify completion.

### Docker Architecture

**Validation Execution:**
- Host path is mounted into validation containers at `/workspace`
- One ephemeral container per `task_validate` call
- Base image: `node:18-alpine` (or `python:3.11-alpine` for pytest)
- Container lifecycle: create → run validation → capture output → destroy

**Server Deployment:**
- Multi-stage Dockerfile builds TypeScript and bundles dependencies
- Can run as MCP server (stdio) or web UI server (HTTP on port 3847)
- Entrypoint script (`scripts/docker-entrypoint.sh`) handles Prisma migrations
- Docker Compose provides persistent web UI with health checks

### Key Design Patterns

**Human-in-the-Loop Enforcement:**
- `task_approve` must be called by humans (documented in tool description)
- Agents cannot modify locked validators directly
- Changes require `task_request_validator_update` flow (not fully implemented)

**Deterministic Validation:**
- All validations run in fresh Docker containers
- No local state pollution between runs
- Stdout/stderr captured for debugging
- Exit codes determine pass/fail

**Audit Trail:**
- `ValidationHistory` table preserves all validator changes
- `ValidationResult` table records every validation attempt
- Metadata tracks creation/update timestamps and authorship

## Validation Types Reference

### Command Validation
Runs arbitrary shell commands. Passes if exit code is 0.

```json
{
  "type": "command",
  "spec": {
    "cmd": ["npm", "test"],
    "cwd": "/workspace/subdir",
    "timeoutSec": 60
  }
}
```

### File Assert Validation
Checks file properties without executing code.

```json
{
  "type": "file_assert",
  "spec": {
    "exists": ["README.md", "package.json"],
    "notEmpty": ["src/index.ts"],
    "checksum": {
      "path": "config.json",
      "sha256": "abc123..."
    },
    "matchesRegex": [
      { "path": "package.json", "pattern": "\"name\":" }
    ]
  }
}
```

### Test Suite Validation
Runs tests using common frameworks.

```json
{
  "type": "test_suite",
  "spec": {
    "framework": "jest",
    "pattern": "**/*.test.ts",
    "cwd": "/workspace"
  }
}
```

Supported frameworks: `jest`, `mocha`, `pytest`

### HTTP Validation
Makes HTTP requests and validates responses.

```json
{
  "type": "http",
  "spec": {
    "method": "GET",
    "url": "http://localhost:3000/health",
    "expectStatus": 200,
    "expectJsonSchema": { "type": "object" },
    "timeoutSec": 10
  }
}
```

## Working with MCP Tools

### Typical Agent Workflow

1. **Agent proposes task:**
   ```
   task_propose({
     title: "Add user authentication",
     description: "Implement JWT-based auth...",
     validation: { type: "test_suite", spec: {...} }
   })
   ```

2. **Human reviews and approves:**
   ```
   task_approve({ taskId: "task_abc123" })
   ```

3. **Agent implements changes:**
   - Edits code, adds tests, etc.

4. **Agent validates work:**
   ```
   task_validate({
     taskId: "task_abc123",
     workspacePath: "/Users/you/project"
   })
   ```

5. **Iterate until passed:**
   - If validation fails, review `stdout`/`stderr` in result
   - Fix issues and call `task_validate` again

### Important Constraints

- **workspacePath parameter:** Must be the absolute path on the HOST machine (not inside the MCP server container). This path gets mounted into validation containers.
- **Agents cannot approve tasks:** `task_approve` is human-only
- **Locked validators require update flow:** Changes to approved validators need human re-approval
- **Validation is authoritative:** Only after approval can validation mark tasks as passed/failed

## Project-Specific Notes

- Database migrations run automatically via `docker-entrypoint.sh` when container starts
- All server logs go to stderr to avoid corrupting JSON-RPC on stdout
- Web UI runs on port 3847 (see `docker-compose.yaml`)
- TypeScript compiles to CommonJS modules (not ES modules)
- Zod schemas validate all validation specs for type safety

## Files to Know

- `src/server.ts` - MCP tool registration and server setup
- `src/managers/TaskManager.ts` - Task CRUD and state management
- `src/managers/ValidationRunner.ts` - Docker-based validation execution
- `src/types/index.ts` - TypeScript interfaces and Zod schemas
- `prisma/schema.prisma` - Database schema
- `scripts/docker-entrypoint.sh` - Container initialization script
