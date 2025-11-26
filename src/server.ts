import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { TaskManager } from "./managers/TaskManager";
import { ValidationRunner } from "./managers/ValidationRunner";
import { ValidationSpec, ValidationSpecSchema } from "./types";

export class ContractorServer {
    private server: McpServer;
    private taskManager: TaskManager;
    private validationRunner: ValidationRunner;

    constructor() {
        this.server = new McpServer({
            name: "contractor-server",
            version: "1.0.0",
        });
        this.taskManager = new TaskManager();
        this.validationRunner = new ValidationRunner();

        this.registerTools();
    }

    private registerTools() {
        this.server.registerTool(
            "task_propose",
            {
                title: "Propose Task",
                description: `Agent proposes a new task with a draft validator. The task starts in 'draft' state and must be approved by a human before validation can be authoritative.

**Workflow:** This is the FIRST step when working on any task. Before doing any work:
1. Call task_propose to define what you will do and how success will be verified
2. Wait for human to call task_approve (you cannot do this yourself)
3. Only then start implementing the task
4. Call task_validate to check your work

**Validation Types:**
- \`command\`: Run a shell command (e.g., build, lint, custom script). Passes if exit code is 0.
- \`file_assert\`: Check file existence, non-empty, checksum, or regex patterns.
- \`test_suite\`: Run tests with pytest, jest, or mocha framework.
- \`http\`: Make HTTP request and verify status code and optional JSON schema.

**Example validation specs:**
- Command: \`{ "type": "command", "spec": { "cmd": ["npm", "run", "build"] } }\`
- File exists: \`{ "type": "file_assert", "spec": { "exists": ["src/index.ts"] } }\`
- Tests pass: \`{ "type": "test_suite", "spec": { "framework": "jest", "pattern": "**/*.test.ts" } }\``,
                inputSchema: {
                    title: z.string().describe("Short title for the task (3-7 words, action-oriented)"),
                    description: z.string().describe("Detailed description of what needs to be done, including acceptance criteria and context"),
                    validation: ValidationSpecSchema.describe("Validation specification that will verify task completion. Choose the appropriate type: 'command', 'file_assert', 'test_suite', or 'http'"),
                },
            },
            async ({ title, description, validation }) => {
                const task = await this.taskManager.createTask(title, description, validation as ValidationSpec);
                return {
                    content: [{ type: "text", text: JSON.stringify({ taskId: task.id }) }],
                };
            }
        );

        this.server.registerTool(
            "task_approve",
            {
                title: "Approve Task",
                description: `Human approves a task, locking its validator. Once approved, the task moves to 'approved' state and validation results become authoritative. Only humans should call this.

**IMPORTANT:** This tool is for HUMANS ONLY. Agents must NOT call this tool.

When a task is approved:
- The validator becomes locked and cannot be modified by the agent
- The task state changes from 'draft' to 'approved'
- task_validate results become authoritative (can mark task as passed/failed)

The human should review the proposed validator to ensure it correctly verifies the task before approving.`,
                inputSchema: {
                    taskId: z.string().describe("The ID of the task to approve"),
                },
            },
            async ({ taskId }) => {
                await this.taskManager.approveTask(taskId);
                return {
                    content: [{ type: "text", text: JSON.stringify({ success: true }) }],
                };
            }
        );

        this.server.registerTool(
            "task_validate",
            {
                title: "Validate Task",
                description: `Run the task's validator to check if the task is complete. Executes validation in a sandboxed Docker container. Returns 'passed' or 'failed' status with detailed results.

**When to use:** Call this AFTER you have made changes to verify your work is complete. You can call this multiple times as you iterate on a solution.

**How it works:**
1. Spins up an isolated Docker container
2. Mounts your workspace into the container
3. Runs the validation (command, tests, file checks, or HTTP request)
4. Returns detailed results including stdout/stderr and exit codes

**Result interpretation:**
- \`passed\`: Your changes satisfy the task requirements. The task is complete.
- \`failed\`: Something is wrong. Check stdout/stderr for details, fix the issue, and validate again.

**Note:** Validation is only authoritative (can mark task as passed) after the human has called task_approve. Before approval, you can still run validation to test your validator logic.`,
                inputSchema: {
                    taskId: z.string().describe("The ID of the task to validate"),
                    workspacePath: z.string().describe("The absolute path to the workspace directory on the HOST machine (e.g., /Users/you/project). This path will be mounted into the validation container."),
                },
            },
            async ({ taskId, workspacePath }) => {
                const task = await this.taskManager.getTask(taskId);
                if (!task) throw new Error("Task not found");

                // Validate the workspace path looks reasonable
                if (!workspacePath || !workspacePath.startsWith('/')) {
                    throw new Error("workspacePath must be an absolute path starting with /");
                }

                console.error(`[task_validate] Task: ${task.title}`);
                console.error(`[task_validate] Host workspace path: ${workspacePath}`);

                const result = await this.validationRunner.run(task, workspacePath);

                const status = result.success ? "passed" : "failed";
                await this.taskManager.updateTaskStatus(taskId, status, result);

                return {
                    content: [{ type: "text", text: JSON.stringify({ status, result }) }],
                };
            }
        );

        this.server.registerTool(
            "task_list",
            {
                title: "List Tasks",
                description: `List all tasks with their current state, validator state, and last validation result. Use this to see an overview of all tasks and their progress.

**When to use:**
- At the start of a session to see what tasks exist and their status
- To check progress across multiple tasks
- To find task IDs for other operations

**Task states:**
- \`draft\`: Task proposed but not yet approved by human
- \`approved\`: Human approved, ready for work
- \`in_progress\`: Work has started (after first validation attempt)
- \`passed\`: Validation succeeded, task is complete
- \`failed\`: Last validation failed, needs more work

**Validator states:**
- \`draft\`: Can be modified (task not yet approved)
- \`locked\`: Cannot be modified (task approved by human)`,
                inputSchema: {},
            },
            async () => {
                const tasks = await this.taskManager.listTasks();
                return {
                    content: [{ type: "text", text: JSON.stringify({ tasks }) }],
                };
            }
        );

        this.server.registerTool(
            "task_get",
            {
                title: "Get Task Details",
                description: `Get detailed information about a specific task including its full validation history and last result.

**When to use:**
- To see the full validation specification for a task
- To review past validation results and error messages
- To understand why a validation failed (check lastResult.stdout and lastResult.stderr)
- To see the complete task description and acceptance criteria

**Returns:** Full task object including:
- title, description
- current state and validatorState
- complete validation specification
- validationHistory (all previous validator versions)
- lastResult (most recent validation output with stdout/stderr)`,
                inputSchema: {
                    taskId: z.string().describe("The ID of the task to retrieve"),
                },
            },
            async ({ taskId }) => {
                const task = await this.taskManager.getTask(taskId);
                return {
                    content: [{ type: "text", text: JSON.stringify({ task }) }],
                };
            }
        );
    }

    async start() {
        const transport = new StdioServerTransport();
        await this.server.connect(transport);
        console.error("Contractor MCP Server running on stdio");
    }
}
