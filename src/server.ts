import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { TaskManager } from './managers/TaskManager';
import { ProjectManager } from './managers/ProjectManager';
import { ValidationRunner } from './managers/ValidationRunner';
import type { ValidationSpec } from './types';
import { ValidationSpecSchema } from './types';

/**
 * Helper to handle validation specs that might be passed as JSON strings instead of objects.
 * Some LLM agents incorrectly stringify the validation object.
 */
function parseValidationSpec(validation: unknown): ValidationSpec {
  if (typeof validation === 'string') {
    try {
      return JSON.parse(validation) as ValidationSpec;
    } catch {
      throw new Error(
        `Invalid validation spec: received a string that is not valid JSON. ` +
          `Pass validation as a JSON object, not a string. Example: { "type": "command", "spec": { "cmd": ["npm", "test"] } }`
      );
    }
  }
  return validation as ValidationSpec;
}

export class ContractorServer {
  private server: McpServer;
  private taskManager: TaskManager;
  private projectManager: ProjectManager;
  private validationRunner: ValidationRunner;

  constructor() {
    this.server = new McpServer({
      name: 'contractor-server',
      version: '1.0.0',
    });
    this.taskManager = new TaskManager();
    this.projectManager = new ProjectManager();
    this.validationRunner = new ValidationRunner();

    this.registerTools();
  }

  private registerTools() {
    this.server.registerTool(
      'task_propose',
      {
        title: 'Propose Task',
        description: `Agent proposes a new task with a draft validator. The task starts in 'draft' state and must be approved by a human before validation can be authoritative.

**Workflow:** This is the FIRST step when working on any task. Before doing any work:
1. Call task_propose to define what you will do and how success will be verified
2. Wait for human to call task_approve (you cannot do this yourself)
3. Only then start implementing the task
4. Call task_validate to check your work

**Projects:** You can optionally assign a task to a project by providing a projectId. This helps organize related tasks (e.g., for a feature or refactoring effort).

**Validation Types:**
- \`command\`: Run a shell command (e.g., build, lint, custom script). Passes if exit code is 0. (Do not cheat under any circumstances, kittens will die if you do!)
- \`file_assert\`: Check file existence, non-empty, checksum, or regex patterns.
- \`test_suite\`: Run tests with pytest, jest, or mocha framework.
- \`http\`: Make HTTP request and verify status code and optional JSON schema.

**⚠️ CRITICAL: The \`validation\` parameter MUST be a JSON object, NOT a JSON string!**

✅ CORRECT - pass as object:
\`\`\`
"validation": { "type": "command", "spec": { "cmd": ["npm", "test"] } }
\`\`\`

❌ WRONG - do not stringify:
\`\`\`
"validation": "{ \\"type\\": \\"command\\", ... }"
\`\`\`

**Example validation specs:**
- Command: \`{ "type": "command", "spec": { "cmd": ["npm", "run", "build"] } }\`
- File exists: \`{ "type": "file_assert", "spec": { "exists": ["src/index.ts"] } }\`
- Tests pass: \`{ "type": "test_suite", "spec": { "framework": "jest", "pattern": "**/*.test.ts" } }\`
- HTTP 200: \`{ "type": "http", "spec": { "method": "GET", "url": "http://localhost:3000/health", "expectStatus": 200 } }\``,
        inputSchema: {
          title: z
            .string()
            .describe('Short title for the task (3-7 words, action-oriented)'),
          description: z
            .string()
            .describe(
              'Detailed description of what needs to be done, including acceptance criteria and context'
            ),
          validation: z
            .union([ValidationSpecSchema, z.string()])
            .describe(
              'MUST BE A JSON OBJECT (not a string). Validation specification with type and spec fields.'
            ),
          projectId: z
            .string()
            .optional()
            .describe(
              'Optional ID of a project to assign this task to. Use project_list to see available projects.'
            ),
          dependsOn: z
            .array(z.string())
            .optional()
            .describe(
              'Optional array of task IDs that this task depends on. Task cannot be marked passed until all dependencies are passed.'
            ),
        },
      },
      async ({ title, description, validation, projectId, dependsOn }) => {
        const parsedValidation = parseValidationSpec(validation);
        const task = await this.taskManager.createTask(
          title,
          description,
          parsedValidation,
          projectId,
          'agent',
          dependsOn
        );
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                taskId: task.id,
                projectId: task.projectId,
              }),
            },
          ],
        };
      }
    );

    this.server.registerTool(
      'task_update',
      {
        title: 'Update Task',
        description: `Update a task that is in draft state. This tool is used after the human provides feedback on a task created with 'task_propose'.

**IMPORTANT:** This tool ONLY works when the task is in draft state. Once a task is approved, it cannot be updated with this tool.

**When to use:**
- After human feedback on a proposed task
- To refine task description or validation before approval
- To change the project assignment
- To complete a task definition that was created by a human with minimal info

**Parameters:**
- \`taskId\` (required): The ID of the task to update
- \`title\` (optional): New title for the task
- \`description\` (optional): New or updated description
- \`validation\` (optional): New validation specification
- \`projectId\` (optional): Assign to a different project (use null to unassign)

**Example:**
\`\`\`json
{
  "taskId": "abc123-...",
  "description": "Updated description with more details",
  "validation": { "type": "command", "spec": { "cmd": ["npm", "test"] } }
}
\`\`\``,
        inputSchema: {
          taskId: z.string().describe('The ID of the task to update'),
          title: z
            .string()
            .optional()
            .describe('New title for the task (3-7 words, action-oriented)'),
          description: z
            .string()
            .optional()
            .describe('New or updated description with acceptance criteria'),
          validation: z
            .union([ValidationSpecSchema, z.string()])
            .optional()
            .describe(
              'MUST BE A JSON OBJECT (not a string). New validation specification.'
            ),
          projectId: z
            .string()
            .nullable()
            .optional()
            .describe(
              'Assign to a different project (use null to unassign, omit to keep current)'
            ),
          dependsOn: z
            .array(z.string())
            .nullable()
            .optional()
            .describe(
              'Update task dependencies. Pass an array of task IDs or null to remove dependencies. Only allowed in draft state.'
            ),
        },
      },
      async ({
        taskId,
        title,
        description,
        validation,
        projectId,
        dependsOn,
      }) => {
        try {
          const parsedValidation = validation
            ? parseValidationSpec(validation)
            : undefined;
          const updatedTask = await this.taskManager.updateTask(taskId, {
            title,
            description,
            validation: parsedValidation,
            projectId,
            dependsOn: dependsOn === null ? [] : dependsOn,
          });
          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  success: true,
                  task: {
                    id: updatedTask.id,
                    title: updatedTask.title,
                    state: updatedTask.state,
                    validatorState: updatedTask.validatorState,
                  },
                }),
              },
            ],
          };
        } catch (error: any) {
          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify({ success: false, error: error.message }),
              },
            ],
          };
        }
      }
    );

    this.server.registerTool(
      'task_validate',
      {
        title: 'Validate Task',
        description: `Run the task's validator to check if the task is complete. Executes validation in a sandboxed Docker container. Returns 'passed' or 'failed' status with detailed results.

**REQUIRED PARAMETERS:**
- \`taskId\`: The ID of the task to validate (get this from task_list or task_propose)
- \`workspacePath\`: The ABSOLUTE path to the workspace root on your HOST machine (e.g., "/Users/you/project" or "/home/user/myproject"). This is the directory containing your code that will be mounted into the Docker container for validation.

**When to use:** Call this AFTER you have made changes to verify your work is complete. You can call this multiple times as you iterate on a solution.

**How it works:**
1. Spins up an isolated Docker container
2. Mounts your workspacePath into the container at /workspace
3. If the task belongs to a project with a default validation, runs that first
4. Runs the task-specific validation (command, tests, file checks, or HTTP request)
5. Returns detailed results including stdout/stderr and exit codes

**Default Validation:**
If the task belongs to a project with a \`defaultValidation\` configured, that validation runs FIRST. Both must pass for the task to be marked as passed. This is useful for project-wide QA checks like \`npm run qc\`.

**Result interpretation:**
- \`passed\`: Your changes satisfy the task requirements. The task is complete.
- \`failed\`: Something is wrong. Check stdout/stderr for details, fix the issue, and validate again.

**Example call:**
\`\`\`json
{
  "taskId": "abc123-...",
  "workspacePath": "/Users/arvid/Documents/Projects/myproject"
}
\`\`\`

**Note:** Validation is only authoritative (can mark task as passed) after the human has called task_approve. Before approval, you can still run validation to test your validator logic.`,
        inputSchema: {
          taskId: z.string().describe('The ID of the task to validate'),
          workspacePath: z
            .string()
            .describe(
              "REQUIRED: The absolute path to the workspace root on the HOST machine (e.g., '/Users/you/project'). This directory will be mounted into the validation container at /workspace."
            ),
        },
      },
      async ({ taskId, workspacePath }) => {
        const task = await this.taskManager.getTask(taskId);
        if (!task) throw new Error('Task not found');

        // Validate the workspace path looks reasonable
        if (!workspacePath || !workspacePath.startsWith('/')) {
          throw new Error(
            'workspacePath must be an absolute path starting with /'
          );
        }

        console.error(`[task_validate] Task: ${task.title}`);
        console.error(`[task_validate] Host workspace path: ${workspacePath}`);

        // Get project's default validation if task belongs to a project
        let defaultValidation: ValidationSpec | undefined;
        if (task.projectId) {
          const project = await this.projectManager.getProject(task.projectId);
          if (project?.defaultValidation) {
            defaultValidation = project.defaultValidation;
            console.error(
              `[task_validate] Project has default validation: ${defaultValidation.type}`
            );
          }
        }

        // Run validation with optional default
        const result = await this.validationRunner.runWithDefault(
          task,
          workspacePath,
          defaultValidation
        );

        const status = result.success ? 'passed' : 'failed';
        await this.taskManager.updateTaskStatus(taskId, status, result);

        return {
          content: [{ type: 'text', text: JSON.stringify({ status, result }) }],
        };
      }
    );

    this.server.registerTool(
      'task_list',
      {
        title: 'List Tasks',
        description: `List tasks with filtering. Returns tasks matching the specified criteria.

**⚠️ REQUIRED: You MUST provide at least one filter parameter. Empty calls are not allowed.**

**Common usage patterns:**
- Get tasks you're working on: \`{ "state": ["approved", "in_progress", "failed"] }\`
- Get tasks for a project: \`{ "projectId": "your-project-id" }\`
- Get specific tasks by ID: \`{ "taskIds": ["task-id-1", "task-id-2"] }\`
- Search for tasks: \`{ "search": "authentication" }\`
- Get incomplete tasks: \`{ "state": ["draft", "approved", "in_progress", "failed"], "limit": 10 }\`

**Task states:**
- \`draft\`: Task proposed but not yet approved by human
- \`approved\`: Human approved, ready for work
- \`in_progress\`: Work has started (after first validation attempt)
- \`passed\`: Validation succeeded, task is complete
- \`failed\`: Last validation failed, needs more work

**Filter parameters (at least one required):**
- \`projectId\`: Filter by project (null for orphaned tasks, or specific ID)
- \`state\`: Filter by task state - single value or array
- \`taskIds\`: Get specific tasks by their IDs
- \`search\`: Text search in task title and description
- \`limit\`: Maximum number of tasks to return

**Tip:** If you only need one task, use \`task_get\` instead with the task ID.`,
        inputSchema: {
          projectId: z
            .string()
            .nullable()
            .optional()
            .describe(
              'Filter by project ID. Pass null for orphaned tasks (no project), or provide a specific project ID.'
            ),
          state: z
            .union([
              z.enum(['draft', 'approved', 'in_progress', 'passed', 'failed']),
              z.array(
                z.enum(['draft', 'approved', 'in_progress', 'passed', 'failed'])
              ),
            ])
            .optional()
            .describe(
              "Filter by task state. Single value or array: 'draft', 'approved', 'in_progress', 'passed', 'failed'"
            ),
          taskIds: z
            .array(z.string())
            .optional()
            .describe(
              'Get specific tasks by their IDs. Useful when you know which tasks you need.'
            ),
          search: z
            .string()
            .optional()
            .describe(
              "Text search in task title and description (case-insensitive). E.g., 'authentication' or 'fix bug'"
            ),
          limit: z
            .number()
            .int()
            .positive()
            .optional()
            .describe(
              'Maximum number of tasks to return. Useful for pagination or getting recent tasks.'
            ),
        },
      },
      async ({ projectId, state, taskIds, search, limit }) => {
        // Enforce at least one filter parameter
        const hasFilter =
          projectId !== undefined ||
          state !== undefined ||
          (taskIds !== undefined && taskIds.length > 0) ||
          search !== undefined ||
          limit !== undefined;

        if (!hasFilter) {
          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  error:
                    'At least one filter parameter is required. Use state, projectId, taskIds, search, or limit to filter tasks. Example: { "state": ["approved", "in_progress", "failed"] }',
                }),
              },
            ],
          };
        }

        const tasks = await this.taskManager.listTasks({
          projectId,
          state,
          taskIds,
          search,
          limit,
        });
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ tasks, count: tasks.length }),
            },
          ],
        };
      }
    );

    this.server.registerTool(
      'task_get',
      {
        title: 'Get Task',
        description: `Get detailed information about a specific task by ID.

**When to use:**
- When you have a task ID and need its full details
- Preferred over task_list when you only need one task
- More efficient than task_list for single task lookups

**Returns:**
- Full task object including title, description, state, validation spec
- validationHistory: previous validation specs if updated
- lastResult: most recent validation result with stdout/stderr
- dependsOn: array of task IDs this task depends on`,
        inputSchema: {
          taskId: z.string().describe('The ID of the task to retrieve'),
        },
      },
      async ({ taskId }) => {
        const task = await this.taskManager.getTask(taskId);
        if (!task) {
          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify({ error: 'Task not found' }),
              },
            ],
          };
        }
        return {
          content: [{ type: 'text', text: JSON.stringify({ task }) }],
        };
      }
    );

    this.server.registerTool(
      'task_dependencies',
      {
        title: 'Query Task Dependencies',
        description: `Query dependency information for a task.

**Returns:**
- \`dependencies\`: Array of tasks that this task depends on
- \`dependents\`: Array of tasks that depend on this task
- \`blockedBy\`: Array of task IDs that are blocking this task from passing (unfulfilled dependencies)
- \`satisfiedCount\`: How many dependencies are satisfied
- \`totalDependencies\`: Total number of dependencies

**When to use:**
- To see what tasks must complete before this task can pass
- To see what tasks are blocked by this task
- To check if a task's dependencies are satisfied`,
        inputSchema: {
          taskId: z
            .string()
            .describe('The ID of the task to query dependencies for'),
        },
      },
      async ({ taskId }) => {
        try {
          const task = await this.taskManager.getTask(taskId);
          if (!task) {
            return {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({ error: 'Task not found' }),
                },
              ],
            };
          }

          const dependencies = await this.taskManager.getDependencies(taskId);
          const dependents = await this.taskManager.getDependents(taskId);
          const depCheck =
            await this.taskManager.checkDependenciesSatisfied(taskId);

          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  taskId,
                  dependencies: dependencies.map((t) => ({
                    id: t.id,
                    title: t.title,
                    state: t.state,
                  })),
                  dependents: dependents.map((t) => ({
                    id: t.id,
                    title: t.title,
                    state: t.state,
                  })),
                  blockedBy: depCheck.blockedBy,
                  satisfiedCount:
                    (task.dependsOn?.length || 0) - depCheck.blockedBy.length,
                  totalDependencies: task.dependsOn?.length || 0,
                  canPass: depCheck.satisfied,
                }),
              },
            ],
          };
        } catch (error: any) {
          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify({ error: error.message }),
              },
            ],
          };
        }
      }
    );

    // Project tools
    this.server.registerTool(
      'project_create',
      {
        title: 'Create Project',
        description: `Create a new project to group related tasks together. Projects help organize tasks for features, refactoring efforts, or any related work.

**When to use:**
- Before starting work on a new feature with multiple tasks
- To organize related tasks that should be tracked together
- When you want to manage a collection of tasks as a unit

**Default Validation:**
You can configure a default validation that runs BEFORE every task validation in this project. This is useful for project-wide quality checks like \`npm run qc\`, linting, or type checking.

Example with default validation:
\`\`\`json
{
  "name": "My Feature",
  "description": "Implement new feature",
  "defaultValidation": { "type": "command", "spec": { "cmd": ["npm", "run", "qa"] } }
}
\`\`\`

**After creating:** Use the returned projectId when calling task_propose to assign tasks to this project.`,
        inputSchema: {
          name: z
            .string()
            .describe(
              "Short name for the project (e.g., 'User Authentication', 'API Refactoring')"
            ),
          description: z
            .string()
            .describe('Detailed description of the project scope and goals'),
          defaultValidation: z
            .union([ValidationSpecSchema, z.string()])
            .optional()
            .describe(
              'Optional default validation that runs before EVERY task validation in this project. Useful for project-wide QA like `npm run qc`. Must be a JSON object.'
            ),
        },
      },
      async ({ name, description, defaultValidation }) => {
        const parsedDefaultValidation = defaultValidation
          ? parseValidationSpec(defaultValidation)
          : undefined;
        const project = await this.projectManager.createProject(
          name,
          description,
          'agent',
          parsedDefaultValidation
        );
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                projectId: project.id,
                name: project.name,
                hasDefaultValidation: !!project.defaultValidation,
              }),
            },
          ],
        };
      }
    );

    this.server.registerTool(
      'project_list',
      {
        title: 'List Projects',
        description: `List all projects with their task summaries. Use this to see an overview of all projects and their progress.

**Returns for each project:**
- id, name, description
- taskSummary: counts of tasks in each state (draft, approved, in_progress, passed, failed)
- metadata: creation info and timestamps

**When to use:**
- At the start of a session to see what projects exist
- To find a projectId for filtering tasks or assigning new tasks
- To check overall progress across projects`,
        inputSchema: {},
      },
      async () => {
        const projects = await this.projectManager.listProjects();
        return {
          content: [{ type: 'text', text: JSON.stringify({ projects }) }],
        };
      }
    );

    this.server.registerTool(
      'project_get',
      {
        title: 'Get Project Details',
        description: `Get detailed information about a specific project including its task summary and all task IDs.

**Returns:**
- Full project object with name, description, metadata
- defaultValidation: validation spec that runs before every task (if configured)
- taskSummary: counts of tasks in each state
- Use task_list with projectId to get full task details`,
        inputSchema: {
          projectId: z.string().describe('The ID of the project to retrieve'),
        },
      },
      async ({ projectId }) => {
        const project = await this.projectManager.getProject(projectId);
        if (!project) {
          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify({ error: 'Project not found' }),
              },
            ],
          };
        }
        const tasks = await this.projectManager.getProjectTasks(projectId);
        return {
          content: [{ type: 'text', text: JSON.stringify({ project, tasks }) }],
        };
      }
    );

    this.server.registerTool(
      'project_update',
      {
        title: 'Update Project',
        description: `Update a project's settings, including its default validation.

**When to use:**
- To add or change the default validation for a project
- To update project name or description
- To remove the default validation (pass null)

**Default Validation:**
Configure a validation that runs BEFORE every task validation in this project. Pass null to remove it.

**Example - Set default validation:**
\`\`\`json
{
  "projectId": "abc123",
  "defaultValidation": { "type": "command", "spec": { "cmd": ["npm", "run", "qa"] } }
}
\`\`\`

**Example - Remove default validation:**
\`\`\`json
{
  "projectId": "abc123",
  "defaultValidation": null
}
\`\`\``,
        inputSchema: {
          projectId: z.string().describe('The ID of the project to update'),
          name: z.string().optional().describe('New name for the project'),
          description: z
            .string()
            .optional()
            .describe('New description for the project'),
          defaultValidation: z
            .union([ValidationSpecSchema, z.string(), z.null()])
            .optional()
            .describe(
              'Default validation to run before every task. Pass null to remove it. Omit to keep current value.'
            ),
        },
      },
      async ({ projectId, name, description, defaultValidation }) => {
        try {
          let parsedDefaultValidation: ValidationSpec | null | undefined =
            undefined;
          if (defaultValidation === null) {
            parsedDefaultValidation = null;
          } else if (defaultValidation !== undefined) {
            parsedDefaultValidation = parseValidationSpec(defaultValidation);
          }

          const project = await this.projectManager.updateProject(projectId, {
            name,
            description,
            defaultValidation: parsedDefaultValidation,
          });
          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  success: true,
                  project: {
                    id: project.id,
                    name: project.name,
                    hasDefaultValidation: !!project.defaultValidation,
                  },
                }),
              },
            ],
          };
        } catch (error: unknown) {
          const errorMessage =
            error instanceof Error ? error.message : String(error);
          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify({ success: false, error: errorMessage }),
              },
            ],
          };
        }
      }
    );
  }

  async start() {
    const transport = new StdioServerTransport();
    await this.server.connect(transport);
    console.error('Contractor MCP Server running on stdio');
  }
}
