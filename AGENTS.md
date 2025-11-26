Deterministic Task Contract MCP Server

1. Purpose

Provide an MCP server that acts as an authoritative, deterministic verifier for agent-created tasks.
Agents cannot mark tasks as “done.” Only the server can, based on locked, human-approved validators.
The server runs ephemerally in Docker, scoped to a task set, ensuring deterministic and isolated validation.

Goal: make agent execution behave like CI for individual tasks—auditable, reproducible, cheat-resistant.

⸻

2. High-Level System Overview

Components
	1.	Task Contract Server (TypeScript, API-first)
	•	Exposes MCP tools over HTTP or stdin/stdout (standard MCP transport).
	•	Stores all task and validator metadata.
	•	Executes validations in a sandboxed environment.
	2.	Ephemeral Validation Runner (Docker per validation)
	•	Server spins up containers for each task_validate call.
	•	Isolation ensures deterministic behavior and prevents side effects.
	•	Compatible with Docker MCP Toolkit.
	3.	State Storage
	•	SQLite or embedded DB inside the container
	•	Full audit logs of:
	•	Task definitions
	•	Validator revisions
	•	Validation outputs
	4.	MCP Integration
	•	Exposes MCP tools:
	•	task_propose
	•	task_approve
	•	task_request_validator_update
	•	task_apply_validator_update
	•	task_validate
	•	task_list
	•	task_get

⸻

3. Task Model

Task

interface Task {
  id: string;
  title: string;
  description: string;
  state: "draft" | "approved" | "in_progress" | "passed" | "failed";

  validatorState: "draft" | "locked";

  validation: ValidationSpec;
  validationHistory: ValidationSpecRevision[];

  lastResult?: ValidationResult;

  metadata: {
    createdBy: "agent" | "human";
    createdAt: string;
    updatedAt: string;
  };
}


⸻

4. Validation Model

ValidationSpec (Typed)

type ValidationSpec =
  | CommandValidation
  | FileAssertValidation
  | TestSuiteValidation
  | HttpValidation;

interface CommandValidation {
  type: "command";
  spec: {
    cmd: string[];
    cwd?: string;
    timeoutSec?: number;
  };
}

interface FileAssertValidation {
  type: "file_assert";
  spec: {
    exists?: string[];
    notEmpty?: string[];
    checksum?: { path: string; sha256: string };
    matchesRegex?: { path: string; pattern: string }[];
  };
}

interface TestSuiteValidation {
  type: "test_suite";
  spec: {
    framework: "pytest" | "jest" | "mocha";
    pattern: string;
    cwd?: string;
  };
}

interface HttpValidation {
  type: "http";
  spec: {
    method: string;
    url: string;
    expectStatus: number;
    expectJsonSchema?: object;
    timeoutSec?: number;
  };
}


⸻

5. Validation Execution Model (Docker)

Every task_validate call triggers:
	1.	Server spins up a Docker container from a pinned base image (Node/Python/etc).
	2.	Project workspace is mounted read-only or read-write per config.
	3.	Validation is executed inside the container.
	4.	Outputs capture:
	•	Exit code
	•	Stdout/stderr
	•	Execution time
	•	Optional artifacts
	5.	Container is destroyed.

ValidationResult

interface ValidationResult {
  success: boolean;
  exitCode?: number;
  stdout?: string;
  stderr?: string;
  durationMs: number;
  timestamp: string;
}


⸻

6. State Machine

Task State Progression

draft → approved → in_progress → passed/failed

Validator State

draft → locked

Rules
	•	validatorState = locked when human calls task_approve.
	•	Agents cannot modify validation when locked.
	•	Any change to validation after a pass invalidates the pass and returns to approved.
	•	task_validate is only authoritative when validator is locked.

⸻

7. MCP Tools (API Contracts)

All tools will be exposed through the MCP server as JSON-RPC over stdin/stdout (default) or HTTP.

1. task_propose

Agent proposes tasks + draft validators.

input: { title, description, validation }
output: { taskId }

2. task_approve

Human locks the validator and marks task as approved.

input: { taskId }
output: { success: true }

3. task_request_validator_update

Agent requests modifications when validator is locked.

input: { taskId, proposedValidation }
output: { requestId }

4. task_apply_validator_update

Human approves proposed validator changes.
	•	Resets task to approved
	•	Keeps history

input: { requestId }
output: { success: true }

5. task_validate

Runs deterministic validation inside ephemeral Docker.

input: { taskId }
output: {
  status: "passed" | "failed",
  result: ValidationResult
}

6. task_list

input: {}
output: { tasks: TaskSummary[] }

7. task_get

input: { taskId }
output: { task: Task }


⸻

8. Execution Workflow (Enforced Protocol)

Planning Phase
	1.	Human: “Fix this bug.”
	2.	Agent: calls task_propose with tasks and draft validators.
	3.	Human inspects validators.
	4.	Human calls task_approve.
	•	validatorState = locked
	•	taskState = approved

Execution Phase
	1.	Agent modifies code / data.
	2.	Agent calls task_validate.
	3.	Server:
	•	Runs Docker container
	•	Executes validation
	•	Updates taskState to passed or failed
	4.	Repeat until all tasks are passed.
	5.	Agent can now output “All tasks done” (only because server confirms it).

⸻

9. Docker Execution Design

Base Image
	•	Node + Python (optional) + build tools
	•	Deterministic versions
	•	Installed test frameworks (pytest, jest, etc.)
	•	Deterministic environment variables

Runner Behavior
	•	One container per validation call
	•	Mount workspace read-only except designated output dirs
	•	Enforce CPU/memory/timeout limits

Compatibility
	•	Fully compatible with Docker MCP Toolkit:
	•	Server runs inside Docker
	•	Validation containers run as children
	•	Sandbox is deterministic and replicable

⸻

10. Auditing

The server maintains a full history of:
	•	Validator changes
	•	Proposal → Approval diff
	•	All validation results
	•	Agent requests for relaxed validators
	•	Human approvals/rejections
	•	Task lifecycle transitions

This history is always retrievable through task_get.

⸻

11. Development Notes (for TypeScript Implementation)

Recommended stack:
	•	Fastify or Express (if using HTTP transport)
	•	SQLite with Prisma (simple persistence)
	•	Dockerode for Docker API integration
	•	Zod for API schema validation
	•	Vitest for internal tests

The core validation executor should be its own module:

class ValidationRunner {
  constructor(private workspacePath: string) {}
  async run(task: Task): Promise<ValidationResult> {
    // spawn docker container, run validator
  }
}