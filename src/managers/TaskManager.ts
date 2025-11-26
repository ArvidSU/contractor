import { PrismaClient } from '@prisma/client';
import { Task, ValidationSpec, ValidationResult, ValidationSpecRevision } from '../types';

// Type aliases for Prisma models (matches generated types)
type PrismaTask = {
    id: string;
    title: string;
    description: string;
    state: string;
    validatorState: string;
    validationSpec: string;
    metadata: string;
    createdAt: Date;
    updatedAt: Date;
};

type PrismaValidationHistory = {
    id: string;
    taskId: string;
    spec: string;
    createdAt: Date;
};

type PrismaValidationResult = {
    id: string;
    taskId: string;
    success: boolean;
    exitCode: number | null;
    stdout: string | null;
    stderr: string | null;
    durationMs: number;
    timestamp: Date;
};

// Prisma enums as string literals
const TaskState = {
    draft: 'draft',
    approved: 'approved',
    in_progress: 'in_progress',
    passed: 'passed',
    failed: 'failed',
} as const;

const ValidatorState = {
    draft: 'draft',
    locked: 'locked',
} as const;

export class TaskManager {
    private prisma: PrismaClient;

    constructor() {
        this.prisma = new PrismaClient();
    }

    async createTask(title: string, description: string, validation: ValidationSpec): Promise<Task> {
        const task = await this.prisma.task.create({
            data: {
                title,
                description,
                state: TaskState.draft,
                validatorState: ValidatorState.draft,
                validationSpec: JSON.stringify(validation),
                metadata: JSON.stringify({
                    createdBy: 'agent',
                    createdAt: new Date().toISOString(),
                    updatedAt: new Date().toISOString(),
                }),
            },
        });
        return this.mapToTask(task, [], []);
    }

    async getTask(id: string): Promise<Task | null> {
        const task = await this.prisma.task.findUnique({
            where: { id },
            include: {
                validationHistory: true,
                validationResults: {
                    orderBy: { timestamp: 'desc' },
                    take: 1,
                },
            },
        });

        if (!task) return null;

        return this.mapToTask(task, task.validationHistory, task.validationResults);
    }

    async listTasks(): Promise<Task[]> {
        const tasks = await this.prisma.task.findMany({
            include: {
                validationHistory: true,
                validationResults: {
                    orderBy: { timestamp: 'desc' },
                    take: 1,
                },
            },
        });

        return tasks.map(t => this.mapToTask(t, t.validationHistory, t.validationResults));
    }

    async approveTask(id: string): Promise<void> {
        const task = await this.prisma.task.findUnique({ where: { id } });
        if (!task) throw new Error('Task not found');

        const metadata = this.markMetadataUpdated(
            this.parseMetadata(task.metadata, task.createdAt.toISOString(), task.updatedAt.toISOString())
        );

        await this.prisma.task.update({
            where: { id },
            data: {
                state: TaskState.approved,
                validatorState: ValidatorState.locked,
                metadata: JSON.stringify(metadata),
            },
        });
    }

    async updateValidation(id: string, newValidation: ValidationSpec): Promise<void> {
        const task = await this.prisma.task.findUnique({ where: { id } });
        if (!task) throw new Error('Task not found');

        if (task.validatorState === ValidatorState.locked) {
            // In a real scenario, this would create a request. For now, we'll allow it but reset state.
            // Or strictly follow the plan: "Agent requests modifications when validator is locked."
            // We will implement the strict flow later. For now, direct update if not locked.
            throw new Error('Validator is locked. Request update instead.');
        }

        await this.prisma.task.update({
            where: { id },
            data: {
                validationSpec: JSON.stringify(newValidation),
            },
        });
    }

    async requestValidatorUpdate(id: string, newValidation: ValidationSpec): Promise<string> {
        // This would store a request. For simplicity in this MVP, we might just return a mock ID
        // or actually store it in a separate table if we added one.
        // The schema didn't have a Request table, so we'll skip persistence for the request itself
        // and just say "Request received" or similar, or maybe we should have added it.
        // Let's assume we just return a generated ID for now.
        return "req_" + Date.now();
    }

    async applyValidatorUpdate(id: string, newValidation: ValidationSpec): Promise<void> {
        // This is called by human to approve the update.
        // 1. Archive current spec to history
        // 2. Update spec
        // 3. Reset task state to approved (if it was passed/failed)

        const task = await this.prisma.task.findUnique({ where: { id } });
        if (!task) throw new Error('Task not found');

        const metadata = this.markMetadataUpdated(
            this.parseMetadata(task.metadata, task.createdAt.toISOString(), task.updatedAt.toISOString())
        );

        await this.prisma.$transaction([
            this.prisma.validationHistory.create({
                data: {
                    taskId: id,
                    spec: task.validationSpec,
                }
            }),
            this.prisma.task.update({
                where: { id },
                data: {
                    validationSpec: JSON.stringify(newValidation),
                    state: TaskState.approved, // Reset state
                    metadata: JSON.stringify(metadata),
                    // validatorState remains locked
                }
            })
        ]);
    }

    async deleteTask(id: string): Promise<void> {
        const task = await this.prisma.task.findUnique({ where: { id } });
        if (!task) throw new Error('Task not found');

        // Delete related records first, then the task
        await this.prisma.$transaction([
            this.prisma.validationResult.deleteMany({ where: { taskId: id } }),
            this.prisma.validationHistory.deleteMany({ where: { taskId: id } }),
            this.prisma.task.delete({ where: { id } }),
        ]);
    }

    async updateTaskStatus(id: string, status: "passed" | "failed", result: ValidationResult): Promise<void> {
        const task = await this.prisma.task.findUnique({ where: { id } });
        if (!task) throw new Error('Task not found');

        const metadata = this.markMetadataUpdated(
            this.parseMetadata(task.metadata, task.createdAt.toISOString(), task.updatedAt.toISOString())
        );

        await this.prisma.task.update({
            where: { id },
            data: {
                state: status === 'passed' ? TaskState.passed : TaskState.failed,
                metadata: JSON.stringify(metadata),
            },
        });

        await this.prisma.validationResult.create({
            data: {
                taskId: id,
                success: result.success,
                exitCode: result.exitCode,
                stdout: result.stdout,
                stderr: result.stderr,
                durationMs: result.durationMs,
                timestamp: new Date(result.timestamp)
            }
        });
    }

    private mapToTask(
        prismaTask: PrismaTask,
        history: PrismaValidationHistory[],
        results: PrismaValidationResult[]
    ): Task {
        const lastResult = results[0] ? {
            success: results[0].success,
            exitCode: results[0].exitCode ?? undefined,
            stdout: results[0].stdout ?? undefined,
            stderr: results[0].stderr ?? undefined,
            durationMs: results[0].durationMs,
            timestamp: results[0].timestamp.toISOString()
        } : undefined;

        // Parse metadata safely, fallback if needed
        const metadata = this.parseMetadata(
            prismaTask.metadata,
            prismaTask.createdAt.toISOString(),
            prismaTask.updatedAt.toISOString()
        );

        return {
            id: prismaTask.id,
            title: prismaTask.title,
            description: prismaTask.description,
            state: prismaTask.state as any,
            validatorState: prismaTask.validatorState as any,
            validation: this.safeParseValidationSpec(prismaTask.validationSpec),
            validationHistory: history.map(h => ({
                id: h.id,
                taskId: h.taskId,
                spec: this.safeParseValidationSpec(h.spec),
                createdAt: h.createdAt.toISOString(),
            })),
            lastResult,
            metadata,
        };
    }

    private parseMetadata(raw: string | null, fallbackCreatedAt: string, fallbackUpdatedAt: string): Task['metadata'] {
        let parsed: Partial<Task['metadata']> = {};
        if (raw) {
            try {
                parsed = JSON.parse(raw);
            } catch (err) {
                parsed = {};
            }
        }

        return {
            createdBy: parsed.createdBy === 'human' ? 'human' : 'agent',
            createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : fallbackCreatedAt,
            updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : fallbackUpdatedAt,
        };
    }

    private markMetadataUpdated(metadata: Task['metadata']): Task['metadata'] {
        return {
            ...metadata,
            updatedAt: new Date().toISOString(),
        };
    }

    private safeParseValidationSpec(raw: string): ValidationSpec {
        try {
            return JSON.parse(raw);
        } catch (err) {
            throw new Error('Failed to parse stored validation spec');
        }
    }
}
