import Fastify from 'fastify';
import path from 'path';
import fs from 'fs';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { JSDOM } from 'jsdom';
import { TaskManager } from '../managers/TaskManager';
import { ProjectManager } from '../managers/ProjectManager';
import { ValidationRunner } from '../managers/ValidationRunner';
import type { ValidationSpec, ValidationResult } from '../types';

// Setup DOMPurify with jsdom for server-side use
const window = new JSDOM('').window;
const purify = DOMPurify(window as any);

// Configure marked options for safe rendering
marked.setOptions({
  breaks: true,
  gfm: true,
});

/**
 * Safely render markdown to HTML with XSS protection
 * Supports: bold, italic, headers, lists, code blocks, blockquotes, and tables
 */
function renderMarkdown(markdown: string): string {
  if (!markdown || typeof markdown !== 'string') {
    return '';
  }

  try {
    // Convert markdown to HTML
    const html = marked(markdown) as string;

    // Sanitize to prevent XSS attacks
    // Allow safe HTML tags for markdown rendering
    const clean = purify.sanitize(html, {
      ALLOWED_TAGS: [
        'h1',
        'h2',
        'h3',
        'h4',
        'h5',
        'h6',
        'p',
        'br',
        'strong',
        'b',
        'em',
        'i',
        'ul',
        'ol',
        'li',
        'code',
        'pre',
        'blockquote',
        'a',
        'hr',
        'table',
        'thead',
        'tbody',
        'th',
        'tr',
        'td',
      ],
      ALLOWED_ATTR: ['href', 'title'],
      KEEP_CONTENT: true,
    });

    return clean;
  } catch (err) {
    console.error('Error rendering markdown:', err);
    // Fallback to plain text if markdown parsing fails
    return `<p>${purify.sanitize(markdown)}</p>`;
  }
}

const PORT = parseInt(process.env.CONTRACTOR_HTTP_PORT || '3847', 10);

export async function startWebServer() {
  const fastify = Fastify({ logger: true });
  const taskManager = new TaskManager();
  const projectManager = new ProjectManager();
  const validationRunner = new ValidationRunner();

  // Get workspace path from environment or use default
  const workspacePath = process.env.HOST_WORKSPACE_PATH || '/workspace';

  // Serve static HTML
  fastify.get('/', async (request, reply) => {
    const htmlPath = path.join(__dirname, 'index.html');
    const html = fs.readFileSync(htmlPath, 'utf-8');
    reply.type('text/html').send(html);
  });

  // ============ UTILITY API ============

  // API: Render markdown to HTML
  fastify.post<{ Body: { markdown: string } }>(
    '/api/render-markdown',
    async (request, reply) => {
      try {
        const { markdown } = request.body;
        if (typeof markdown !== 'string') {
          reply.status(400);
          return { error: 'markdown must be a string' };
        }
        const html = renderMarkdown(markdown);
        return { html };
      } catch (err: any) {
        reply.status(500);
        return { error: err.message };
      }
    }
  );

  // ============ PROJECT API ============

  // API: List all projects
  fastify.get('/api/projects', async (_request, _reply) => {
    const projects = await projectManager.listProjects();
    return { projects };
  });

  // API: Get single project
  fastify.get<{ Params: { id: string } }>(
    '/api/projects/:id',
    async (request, reply) => {
      const project = await projectManager.getProject(request.params.id);
      if (!project) {
        reply.status(404);
        return { error: 'Project not found' };
      }
      const tasks = await projectManager.getProjectTasks(request.params.id);
      return { project, tasks };
    }
  );

  // API: Create project
  fastify.post<{
    Body: {
      name: string;
      description: string;
      defaultValidation?: ValidationSpec;
    };
  }>('/api/projects', async (request, reply) => {
    try {
      const { name, description, defaultValidation } = request.body;
      const project = await projectManager.createProject(
        name,
        description,
        'human',
        defaultValidation
      );
      return { success: true, project };
    } catch (err: unknown) {
      reply.status(400);
      const message = err instanceof Error ? err.message : String(err);
      return { error: message };
    }
  });

  // API: Update project
  fastify.patch<{
    Params: { id: string };
    Body: {
      name?: string;
      description?: string;
      defaultValidation?: ValidationSpec | null;
    };
  }>('/api/projects/:id', async (request, reply) => {
    try {
      const project = await projectManager.updateProject(
        request.params.id,
        request.body
      );
      return { success: true, project };
    } catch (err: unknown) {
      reply.status(400);
      const message = err instanceof Error ? err.message : String(err);
      return { error: message };
    }
  });

  // API: Delete project
  fastify.delete<{ Params: { id: string }; Querystring: { cascade?: string } }>(
    '/api/projects/:id',
    async (request, reply) => {
      try {
        const cascade = request.query.cascade === 'true';
        await projectManager.deleteProject(request.params.id, cascade);
        return { success: true };
      } catch (err: any) {
        reply.status(400);
        return { error: err.message };
      }
    }
  );

  // ============ TASK API ============

  // API: List all tasks (with optional filters)
  fastify.get<{
    Querystring: {
      projectId?: string;
      state?: string;
      search?: string;
      limit?: string;
    };
  }>('/api/tasks', async (request, _reply) => {
    const { projectId, state, search, limit } = request.query;

    // Build filter object
    const filters: {
      projectId?: string | null;
      state?: string | string[];
      search?: string;
      limit?: number;
    } = {};

    // Convert 'null' string to actual null, undefined stays undefined (all tasks)
    if (projectId !== undefined) {
      filters.projectId = projectId === 'null' ? null : projectId;
    }

    // State filter (comma-separated for multiple)
    if (state) {
      filters.state = state.includes(',') ? state.split(',') : state;
    }

    // Search filter
    if (search) {
      filters.search = search;
    }

    // Limit filter
    if (limit) {
      filters.limit = parseInt(limit, 10);
    }

    const tasks = await taskManager.listTasks(
      Object.keys(filters).length > 0 ? filters : undefined
    );
    return { tasks, count: tasks.length };
  });

  // API: Get single task
  fastify.get<{ Params: { id: string } }>(
    '/api/tasks/:id',
    async (request, reply) => {
      const task = await taskManager.getTask(request.params.id);
      if (!task) {
        reply.status(404);
        return { error: 'Task not found' };
      }
      return { task };
    }
  );

  // API: Approve task (human action - locks validator)
  fastify.post<{ Params: { id: string } }>(
    '/api/tasks/:id/approve',
    async (request, reply) => {
      try {
        await taskManager.approveTask(request.params.id);
        return { success: true };
      } catch (err: any) {
        reply.status(400);
        return { error: err.message };
      }
    }
  );

  // API: Unapprove task (human action - unlocks validator and resets to draft)
  fastify.post<{ Params: { id: string } }>(
    '/api/tasks/:id/unapprove',
    async (request, reply) => {
      try {
        await taskManager.unapproveTask(request.params.id);
        return { success: true };
      } catch (err: any) {
        reply.status(400);
        return { error: err.message };
      }
    }
  );

  // API: Get task validation history
  fastify.get<{ Params: { id: string } }>(
    '/api/tasks/:id/history',
    async (request, reply) => {
      const task = await taskManager.getTask(request.params.id);
      if (!task) {
        reply.status(404);
        return { error: 'Task not found' };
      }
      return { history: task.validationHistory };
    }
  );

  // API: Get task dependencies
  fastify.get<{ Params: { id: string } }>(
    '/api/tasks/:id/dependencies',
    async (request, reply) => {
      try {
        const dependencies = await taskManager.getDependencies(
          request.params.id
        );
        const depCheck = await taskManager.checkDependenciesSatisfied(
          request.params.id
        );
        const task = await taskManager.getTask(request.params.id);

        return {
          dependencies: dependencies.map((t) => ({
            id: t.id,
            title: t.title,
            state: t.state,
          })),
          blockedBy: depCheck.blockedBy,
          satisfied: depCheck.satisfied,
          satisfiedCount:
            (task?.dependsOn?.length || 0) - depCheck.blockedBy.length,
          totalDependencies: task?.dependsOn?.length || 0,
        };
      } catch (err: any) {
        reply.status(400);
        return { error: err.message };
      }
    }
  );

  // API: Get task dependents
  fastify.get<{ Params: { id: string } }>(
    '/api/tasks/:id/dependents',
    async (request, reply) => {
      try {
        const dependents = await taskManager.getDependents(request.params.id);
        return {
          dependents: dependents.map((t) => ({
            id: t.id,
            title: t.title,
            state: t.state,
          })),
        };
      } catch (err: any) {
        reply.status(400);
        return { error: err.message };
      }
    }
  );

  // API: Create task (human action - creates draft task)
  fastify.post<{
    Body: {
      title: string;
      description?: string;
      projectId?: string;
      dependsOn?: string[];
    };
  }>('/api/tasks', async (request, reply) => {
    try {
      const { title, description, projectId, dependsOn } = request.body;
      if (!title || !title.trim()) {
        reply.status(400);
        return { error: 'Title is required' };
      }
      // Create task with human as creator, optional description, no validation (will use default)
      const task = await taskManager.createTask(
        title.trim(),
        description?.trim(),
        undefined, // validation - will use default placeholder
        projectId,
        'human', // createdBy
        dependsOn
      );
      return { success: true, task };
    } catch (err: any) {
      reply.status(400);
      return { error: err.message };
    }
  });

  // API: Delete task (human action)
  fastify.delete<{ Params: { id: string } }>(
    '/api/tasks/:id',
    async (request, reply) => {
      try {
        await taskManager.deleteTask(request.params.id);
        return { success: true };
      } catch (err: any) {
        reply.status(400);
        return { error: err.message };
      }
    }
  );

  // ============ VALIDATION API ============

  // API: Run validation for a specific task
  fastify.post<{ Params: { id: string }; Body: { workspacePath?: string } }>(
    '/api/tasks/:id/validate',
    async (request, reply) => {
      try {
        const task = await taskManager.getTask(request.params.id);
        if (!task) {
          reply.status(404);
          return { error: 'Task not found' };
        }

        // Get workspace path from request body or use default
        const hostWorkspacePath = request.body?.workspacePath || workspacePath;

        // Get project's default validation if task belongs to a project
        let defaultValidation: ValidationSpec | undefined;
        if (task.projectId) {
          const project = await projectManager.getProject(task.projectId);
          if (project?.defaultValidation) {
            defaultValidation = project.defaultValidation;
          }
        }

        // Run validation
        const result = await validationRunner.runWithDefault(
          task,
          hostWorkspacePath,
          defaultValidation
        );

        // Update task status based on result
        const status = result.success ? 'passed' : 'failed';
        await taskManager.updateTaskStatus(request.params.id, status, result);

        return {
          taskId: task.id,
          status,
          result,
        };
      } catch (err: any) {
        reply.status(500);
        return { error: err.message };
      }
    }
  );

  // API: Run validation for all tasks in a project
  fastify.post<{ Params: { id: string }; Body: { workspacePath?: string } }>(
    '/api/projects/:id/validate',
    async (request, reply) => {
      try {
        const project = await projectManager.getProject(request.params.id);
        if (!project) {
          reply.status(404);
          return { error: 'Project not found' };
        }

        const hostWorkspacePath = request.body?.workspacePath || workspacePath;
        const defaultValidation = project.defaultValidation;

        // Get all tasks in this project
        const tasks = await taskManager.listTasks({
          projectId: request.params.id,
        });

        const results: Array<{
          taskId: string;
          title: string;
          status: 'passed' | 'failed';
          result: ValidationResult;
        }> = [];

        for (const task of tasks) {
          const result = await validationRunner.runWithDefault(
            task,
            hostWorkspacePath,
            defaultValidation
          );
          const status = result.success ? 'passed' : 'failed';
          await taskManager.updateTaskStatus(task.id, status, result);
          results.push({
            taskId: task.id,
            title: task.title,
            status,
            result,
          });
        }

        const passedCount = results.filter((r) => r.status === 'passed').length;
        const failedCount = results.filter((r) => r.status === 'failed').length;

        return {
          projectId: project.id,
          projectName: project.name,
          summary: {
            total: results.length,
            passed: passedCount,
            failed: failedCount,
          },
          results,
        };
      } catch (err: any) {
        reply.status(500);
        return { error: err.message };
      }
    }
  );

  // API: Run validation for all tasks
  fastify.post<{ Body: { workspacePath?: string } }>(
    '/api/validate',
    async (request, reply) => {
      try {
        const hostWorkspacePath = request.body?.workspacePath || workspacePath;

        // Get all tasks
        const tasks = await taskManager.listTasks();

        const results: Array<{
          taskId: string;
          title: string;
          projectId?: string;
          status: 'passed' | 'failed';
          result: ValidationResult;
        }> = [];

        for (const task of tasks) {
          // Get project's default validation if task belongs to a project
          let defaultValidation: ValidationSpec | undefined;
          if (task.projectId) {
            const project = await projectManager.getProject(task.projectId);
            if (project?.defaultValidation) {
              defaultValidation = project.defaultValidation;
            }
          }

          const result = await validationRunner.runWithDefault(
            task,
            hostWorkspacePath,
            defaultValidation
          );
          const status = result.success ? 'passed' : 'failed';
          await taskManager.updateTaskStatus(task.id, status, result);
          results.push({
            taskId: task.id,
            title: task.title,
            projectId: task.projectId,
            status,
            result,
          });
        }

        const passedCount = results.filter((r) => r.status === 'passed').length;
        const failedCount = results.filter((r) => r.status === 'failed').length;

        return {
          summary: {
            total: results.length,
            passed: passedCount,
            failed: failedCount,
          },
          results,
        };
      } catch (err: any) {
        reply.status(500);
        return { error: err.message };
      }
    }
  );

  // Start server
  try {
    await fastify.listen({ port: PORT, host: '0.0.0.0' });
    console.log(`Contractor Web UI running at http://localhost:${PORT}`);
  } catch (err) {
    fastify.log.error(err);
    process.exit(1);
  }
}

// Run if executed directly
startWebServer();
