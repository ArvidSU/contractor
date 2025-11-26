# Contractor MCP Server

A deterministic task contract server that acts as an authoritative verifier for agent-created tasks. Agents cannot mark tasks as "done" — only the server can, based on locked, human-approved validators.

## Purpose

Contractor makes agent execution behave like CI for individual tasks — auditable, reproducible, and cheat-resistant. It enforces a strict workflow where:

1. **Agents propose tasks** with draft validators
2. **Humans approve** the validators, locking them
3. **Agents work** on the tasks
4. **Server validates** completion deterministically in Docker containers

## Features

- **4 Validation Types**: Command, File Assert, Test Suite, HTTP
- **Deterministic Execution**: Validations run in isolated Docker containers
- **Audit Trail**: Full history of validator changes and validation results
- **MCP Integration**: Exposes tools via Model Context Protocol

## Installation

```bash
# Install dependencies
npm install

# Generate Prisma client
npx prisma generate

# Build the project
npm run build
```

## Usage

### As an MCP Server

The server runs over stdio and can be used with any MCP-compatible client:

```bash
npm start
```

### With Docker MCP Toolkit

Add to your `contractor-catalog.yaml`:

```yaml
contractor:
  build:
    dockerfile: Dockerfile
  mounts:
    - type: bind
      source: /path/to/your/workspace
      target: /workspace
```

## MCP Tools

| Tool | Description |
|------|-------------|
| `task_propose` | Agent proposes a new task with a draft validator |
| `task_approve` | Human approves and locks the validator |
| `task_validate` | Run validation in Docker container |
| `task_list` | List all tasks with their status |
| `task_get` | Get detailed task information |

## Validation Types

### Command Validation
```json
{
  "type": "command",
  "spec": {
    "cmd": ["npm", "test"],
    "cwd": "/workspace",
    "timeoutSec": 60
  }
}
```

### File Assert Validation
```json
{
  "type": "file_assert",
  "spec": {
    "exists": ["README.md"],
    "notEmpty": ["src/index.ts"],
    "matchesRegex": [{ "path": "package.json", "pattern": "\"name\":" }]
  }
}
```

### Test Suite Validation
```json
{
  "type": "test_suite",
  "spec": {
    "framework": "jest",
    "pattern": "**/*.test.ts"
  }
}
```

### HTTP Validation
```json
{
  "type": "http",
  "spec": {
    "method": "GET",
    "url": "http://localhost:3000/health",
    "expectStatus": 200
  }
}
```

## Task Lifecycle

```
draft → approved → in_progress → passed/failed
```

- **draft**: Task proposed, validator can be modified
- **approved**: Validator locked, validation is authoritative
- **passed/failed**: Validation result from the server

## License

MIT
