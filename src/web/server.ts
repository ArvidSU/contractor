import Fastify from 'fastify';
import path from 'path';
import fs from 'fs';
import { TaskManager } from '../managers/TaskManager';
import { Task } from '../types';

const PORT = parseInt(process.env.CONTRACTOR_HTTP_PORT || '3847', 10);

export async function startWebServer() {
    const fastify = Fastify({ logger: true });
    const taskManager = new TaskManager();

    // Serve static HTML
    fastify.get('/', async (request, reply) => {
        const htmlPath = path.join(__dirname, 'index.html');
        const html = fs.readFileSync(htmlPath, 'utf-8');
        reply.type('text/html').send(html);
    });

    // API: List all tasks
    fastify.get('/api/tasks', async (request, reply) => {
        const tasks = await taskManager.listTasks();
        return { tasks };
    });

    // API: Get single task
    fastify.get<{ Params: { id: string } }>('/api/tasks/:id', async (request, reply) => {
        const task = await taskManager.getTask(request.params.id);
        if (!task) {
            reply.status(404);
            return { error: 'Task not found' };
        }
        return { task };
    });

    // API: Approve task (human action - locks validator)
    fastify.post<{ Params: { id: string } }>('/api/tasks/:id/approve', async (request, reply) => {
        try {
            await taskManager.approveTask(request.params.id);
            return { success: true };
        } catch (err: any) {
            reply.status(400);
            return { error: err.message };
        }
    });

    // API: Get task validation history
    fastify.get<{ Params: { id: string } }>('/api/tasks/:id/history', async (request, reply) => {
        const task = await taskManager.getTask(request.params.id);
        if (!task) {
            reply.status(404);
            return { error: 'Task not found' };
        }
        return { history: task.validationHistory };
    });

    // API: Delete task (human action)
    fastify.delete<{ Params: { id: string } }>('/api/tasks/:id', async (request, reply) => {
        try {
            await taskManager.deleteTask(request.params.id);
            return { success: true };
        } catch (err: any) {
            reply.status(400);
            return { error: err.message };
        }
    });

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
