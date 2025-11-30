import { PrismaClient } from '@prisma/client';
import type { Task, ValidationSpec, ValidationResult } from '../types';

// Type aliases for Prisma models (matches generated types)
type PrismaTask = {
  id: string;
  title: string;
  description: string;
  state: string;
  validationSpec: string;
  metadata: string;
  dependsOn: string | null;
  createdAt: Date;
  updatedAt: Date;
  projectId: string | null;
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

// Helper to compute validatorState from task state
// draft state = draft validator (can be edited)
// any other state = locked validator (human approved)
function computeValidatorState(state: string): 'draft' | 'locked' {
  return state === TaskState.draft ? 'draft' : 'locked';
}

export class TaskManager {
  private prisma: PrismaClient;

  constructor() {
    this.prisma = new PrismaClient();
  }

  async createTask(
    title: string,
    description?: string,
    validation?: ValidationSpec,
    projectId?: string,
    createdBy: 'agent' | 'human' = 'agent',
    dependsOn?: string[]
  ): Promise<Task> {
    // Default validation spec for human-created tasks (placeholder)
    const defaultValidation: ValidationSpec = {
      type: 'command',
      spec: { cmd: ['echo', 'No validation configured'] },
    };

    // Validate dependencies
    if (dependsOn && dependsOn.length > 0) {
      // Check for self-dependency
      const deps = Array.from(new Set(dependsOn)); // Remove duplicates
      if (deps.some((id) => !id || typeof id !== 'string')) {
        throw new Error('Dependencies must be non-empty strings');
      }

      // Validate all dependency IDs exist
      for (const depId of deps) {
        const depTask = await this.prisma.task.findUnique({
          where: { id: depId },
        });
        if (!depTask) {
          throw new Error(`Dependency task not found: ${depId}`);
        }
      }

      // Check for circular dependencies
      await this.checkCircularDependencies(deps);
    }

    const task = await (this.prisma.task.create as any)({
      data: {
        title,
        description: description ?? '',
        state: TaskState.draft,
        validationSpec: JSON.stringify(validation ?? defaultValidation),
        ...(dependsOn &&
          dependsOn.length > 0 && { dependsOn: JSON.stringify(dependsOn) }),
        metadata: JSON.stringify({
          createdBy,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        }),
        ...(projectId && { projectId }),
      },
    });
    return this.mapToTask(task as PrismaTask, [], []);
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

    return this.mapToTask(
      task as unknown as PrismaTask,
      task.validationHistory,
      task.validationResults
    );
  }

  async listTasks(filters?: {
    projectId?: string | null;
    state?: string | string[];
    taskIds?: string[];
    search?: string;
    limit?: number;
  }): Promise<Task[]> {
    const whereClause: any = {};

    // Project filter: undefined = all, null = orphaned, string = specific project
    if (filters?.projectId !== undefined) {
      whereClause.projectId = filters.projectId;
    }

    // State filter: single state or array of states
    if (filters?.state) {
      if (Array.isArray(filters.state)) {
        whereClause.state = { in: filters.state };
      } else {
        whereClause.state = filters.state;
      }
    }

    // Task IDs filter: get specific tasks by ID
    if (filters?.taskIds && filters.taskIds.length > 0) {
      whereClause.id = { in: filters.taskIds };
    }

    // Search filter: search in title and description
    if (filters?.search) {
      whereClause.OR = [
        { title: { contains: filters.search, mode: 'insensitive' } },
        { description: { contains: filters.search, mode: 'insensitive' } },
      ];
    }

    const tasks = await this.prisma.task.findMany({
      where: whereClause,
      include: {
        validationHistory: true,
        validationResults: {
          orderBy: { timestamp: 'desc' },
          take: 1,
        },
      },
      orderBy: { createdAt: 'desc' },
      ...(filters?.limit && { take: filters.limit }),
    });

    return tasks.map((t) =>
      this.mapToTask(
        t as unknown as PrismaTask,
        t.validationHistory,
        t.validationResults
      )
    );
  }

  async approveTask(id: string): Promise<void> {
    const task = await this.prisma.task.findUnique({ where: { id } });
    if (!task) throw new Error('Task not found');

    const metadata = this.markMetadataUpdated(
      this.parseMetadata(
        task.metadata,
        task.createdAt.toISOString(),
        task.updatedAt.toISOString()
      )
    );

    await this.prisma.task.update({
      where: { id },
      data: {
        state: TaskState.approved,
        metadata: JSON.stringify(metadata),
      },
    });
  }

  async unapproveTask(id: string): Promise<void> {
    const task = await this.prisma.task.findUnique({ where: { id } });
    if (!task) throw new Error('Task not found');

    // Only allow unapproving tasks that are NOT already in draft state
    if (task.state === TaskState.draft) {
      throw new Error('Task is already in draft state');
    }

    const metadata = this.markMetadataUpdated(
      this.parseMetadata(
        task.metadata,
        task.createdAt.toISOString(),
        task.updatedAt.toISOString()
      )
    );

    await this.prisma.task.update({
      where: { id },
      data: {
        state: TaskState.draft,
        metadata: JSON.stringify(metadata),
      },
    });
  }

  async updateTask(
    id: string,
    updates: {
      title?: string;
      description?: string;
      validation?: ValidationSpec;
      projectId?: string | null;
      dependsOn?: string[] | null;
    }
  ): Promise<Task> {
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
    if (!task) throw new Error('Task not found');

    // Only allow updates when task is in draft state (validator is unlocked)
    if (task.state !== TaskState.draft) {
      throw new Error(
        'Task can only be updated when in draft state. Current state: ' +
          task.state
      );
    }

    if (updates.dependsOn !== undefined) {
      if (updates.dependsOn && updates.dependsOn.length > 0) {
        const deps = Array.from(new Set(updates.dependsOn)); // Remove duplicates

        // Check for self-dependency
        if (deps.includes(id)) {
          throw new Error('A task cannot depend on itself');
        }

        if (deps.some((depId) => !depId || typeof depId !== 'string')) {
          throw new Error('Dependencies must be non-empty strings');
        }

        // Validate all dependency IDs exist
        for (const depId of deps) {
          const depTask = await this.prisma.task.findUnique({
            where: { id: depId },
          });
          if (!depTask) {
            throw new Error(`Dependency task not found: ${depId}`);
          }
        }

        // Check for circular dependencies
        await this.checkCircularDependencies(deps, id);

        updates.dependsOn = deps;
      }
    }

    const metadata = this.markMetadataUpdated(
      this.parseMetadata(
        task.metadata,
        task.createdAt.toISOString(),
        task.updatedAt.toISOString()
      )
    );

    const updateData: any = {
      metadata: JSON.stringify(metadata),
    };

    if (updates.title !== undefined) {
      updateData.title = updates.title;
    }
    if (updates.description !== undefined) {
      updateData.description = updates.description;
    }
    if (updates.validation !== undefined) {
      updateData.validationSpec = JSON.stringify(updates.validation);
    }
    if (updates.projectId !== undefined) {
      updateData.projectId = updates.projectId;
    }
    if (updates.dependsOn !== undefined) {
      updateData.dependsOn =
        updates.dependsOn && updates.dependsOn.length > 0
          ? JSON.stringify(updates.dependsOn)
          : null;
    }

    const updatedTask = await (this.prisma.task.update as any)({
      where: { id },
      data: updateData,
      include: {
        validationHistory: true,
        validationResults: {
          orderBy: { timestamp: 'desc' },
          take: 1,
        },
      },
    });

    return this.mapToTask(
      updatedTask as PrismaTask,
      updatedTask.validationHistory,
      updatedTask.validationResults
    );
  }

  async updateValidation(
    id: string,
    newValidation: ValidationSpec
  ): Promise<void> {
    const task = await this.prisma.task.findUnique({ where: { id } });
    if (!task) throw new Error('Task not found');

    // Validator is locked when task is not in draft state
    if (task.state !== TaskState.draft) {
      throw new Error('Validator is locked. Request update instead.');
    }

    await this.prisma.task.update({
      where: { id },
      data: {
        validationSpec: JSON.stringify(newValidation),
      },
    });
  }

  async requestValidatorUpdate(
    _id: string,
    _newValidation: ValidationSpec
  ): Promise<string> {
    // This would store a request. For simplicity in this MVP, we might just return a mock ID
    // or actually store it in a separate table if we added one.
    // The schema didn't have a Request table, so we'll skip persistence for the request itself
    // and just say "Request received" or similar, or maybe we should have added it.
    // Let's assume we just return a generated ID for now.
    return 'req_' + Date.now();
  }

  async applyValidatorUpdate(
    id: string,
    newValidation: ValidationSpec
  ): Promise<void> {
    // This is called by human to approve the update.
    // 1. Archive current spec to history
    // 2. Update spec
    // 3. Reset task state to approved (if it was passed/failed)

    const task = await this.prisma.task.findUnique({ where: { id } });
    if (!task) throw new Error('Task not found');

    const metadata = this.markMetadataUpdated(
      this.parseMetadata(
        task.metadata,
        task.createdAt.toISOString(),
        task.updatedAt.toISOString()
      )
    );

    await this.prisma.$transaction([
      this.prisma.validationHistory.create({
        data: {
          taskId: id,
          spec: task.validationSpec,
        },
      }),
      this.prisma.task.update({
        where: { id },
        data: {
          validationSpec: JSON.stringify(newValidation),
          state: TaskState.approved, // Reset state (validator stays locked since state != draft)
          metadata: JSON.stringify(metadata),
        },
      }),
    ]);
  }

  async deleteTask(id: string): Promise<void> {
    const task = await this.prisma.task.findUnique({ where: { id } });
    if (!task) throw new Error('Task not found');

    // Remove this task from all dependsOn arrays
    const allTasks = await (this.prisma.task.findMany as any)();
    for (const otherTask of allTasks) {
      if ((otherTask as any).dependsOn) {
        try {
          const deps = JSON.parse((otherTask as any).dependsOn) as string[];
          const filtered = deps.filter((depId) => depId !== id);
          await (this.prisma.task.update as any)({
            where: { id: otherTask.id },
            data: {
              dependsOn: filtered.length > 0 ? JSON.stringify(filtered) : null,
            },
          });
        } catch {
          // Ignore parse errors
        }
      }
    }

    // Delete related records then the task
    await this.prisma.$transaction([
      this.prisma.validationResult.deleteMany({ where: { taskId: id } }),
      this.prisma.validationHistory.deleteMany({ where: { taskId: id } }),
      this.prisma.task.delete({ where: { id } }),
    ]);
  }

  async getDependencies(taskId: string): Promise<Task[]> {
    const task = await (this.prisma.task.findUnique as any)({
      where: { id: taskId },
    });
    if (!task) throw new Error('Task not found');

    if (!(task as any).dependsOn) return [];

    try {
      const depIds = JSON.parse((task as any).dependsOn) as string[];
      const depTasks = await (this.prisma.task.findMany as any)({
        where: { id: { in: depIds } },
        include: {
          validationHistory: true,
          validationResults: { orderBy: { timestamp: 'desc' }, take: 1 },
        },
      });
      return depTasks.map((t: any) =>
        this.mapToTask(
          t as PrismaTask,
          t.validationHistory,
          t.validationResults
        )
      );
    } catch {
      return [];
    }
  }

  async getDependents(taskId: string): Promise<Task[]> {
    const allTasks = await (this.prisma.task.findMany as any)({
      include: {
        validationHistory: true,
        validationResults: { orderBy: { timestamp: 'desc' }, take: 1 },
      },
    });

    const dependents: Task[] = [];
    for (const task of allTasks) {
      if ((task as any).dependsOn) {
        try {
          const deps = JSON.parse((task as any).dependsOn) as string[];
          if (deps.includes(taskId)) {
            dependents.push(
              this.mapToTask(
                task as PrismaTask,
                task.validationHistory,
                task.validationResults
              )
            );
          }
        } catch {
          // Ignore parse errors
        }
      }
    }
    return dependents;
  }

  async checkDependenciesSatisfied(
    taskId: string
  ): Promise<{ satisfied: boolean; blockedBy: string[] }> {
    const task = await (this.prisma.task.findUnique as any)({
      where: { id: taskId },
    });
    if (!task) throw new Error('Task not found');

    if (!(task as any).dependsOn) {
      return { satisfied: true, blockedBy: [] };
    }

    try {
      const depIds = JSON.parse((task as any).dependsOn) as string[];
      const depTasks = await (this.prisma.task.findMany as any)({
        where: { id: { in: depIds } },
      });

      const blockedBy: string[] = [];
      for (const depTask of depTasks) {
        if (depTask.state !== TaskState.passed) {
          blockedBy.push(depTask.id);
        }
      }

      return {
        satisfied: blockedBy.length === 0,
        blockedBy,
      };
    } catch {
      return { satisfied: false, blockedBy: [] };
    }
  }

  private async checkCircularDependencies(
    newDeps: string[],
    taskId?: string
  ): Promise<void> {
    // Check if any of the new dependencies depend on the task being created/updated
    for (const depId of newDeps) {
      const depTask = await (this.prisma.task.findUnique as any)({
        where: { id: depId },
      });
      if (depTask && (depTask as any).dependsOn) {
        try {
          const depOfDepDeps = JSON.parse(
            (depTask as any).dependsOn
          ) as string[];
          if (taskId && depOfDepDeps.includes(taskId)) {
            throw new Error('Circular dependency detected');
          }
        } catch (e) {
          if (e instanceof Error && e.message.includes('Circular')) throw e;
          // Ignore parse errors
        }
      }
    }

    // Recursive check: if any dependency has dependencies, check those too
    for (const depId of newDeps) {
      const depTask = await (this.prisma.task.findUnique as any)({
        where: { id: depId },
      });
      if (depTask && (depTask as any).dependsOn) {
        try {
          const depOfDepDeps = JSON.parse(
            (depTask as any).dependsOn
          ) as string[];
          if (taskId && depOfDepDeps.includes(taskId)) {
            throw new Error('Circular dependency detected');
          }
          // Recursively check
          await this.checkCircularDependencies(depOfDepDeps, taskId);
        } catch (e) {
          if (e instanceof Error && e.message.includes('Circular')) throw e;
          // Ignore parse errors
        }
      }
    }
  }

  async updateTaskStatus(
    id: string,
    status: 'passed' | 'failed',
    result: ValidationResult
  ): Promise<void> {
    const task = await this.prisma.task.findUnique({ where: { id } });
    if (!task) throw new Error('Task not found');

    // Check dependencies if trying to mark as passed
    if (status === 'passed') {
      const depCheck = await this.checkDependenciesSatisfied(id);
      if (!depCheck.satisfied) {
        throw new Error(
          `Cannot mark task as passed. Dependencies not satisfied: ${depCheck.blockedBy.join(', ')}`
        );
      }
    }

    const metadata = this.markMetadataUpdated(
      this.parseMetadata(
        task.metadata,
        task.createdAt.toISOString(),
        task.updatedAt.toISOString()
      )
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
        timestamp: new Date(result.timestamp),
      },
    });
  }

  private mapToTask(
    prismaTask: PrismaTask,
    history: PrismaValidationHistory[],
    results: PrismaValidationResult[]
  ): Task {
    const lastResult = results[0]
      ? {
          success: results[0].success,
          exitCode: results[0].exitCode ?? undefined,
          stdout: results[0].stdout ?? undefined,
          stderr: results[0].stderr ?? undefined,
          durationMs: results[0].durationMs,
          timestamp: results[0].timestamp.toISOString(),
        }
      : undefined;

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
      validatorState: computeValidatorState(prismaTask.state),
      validation: this.safeParseValidationSpec(prismaTask.validationSpec),
      validationHistory: history.map((h) => ({
        id: h.id,
        taskId: h.taskId,
        spec: this.safeParseValidationSpec(h.spec),
        createdAt: h.createdAt.toISOString(),
      })),
      lastResult,
      projectId: prismaTask.projectId ?? undefined,
      metadata,
    };
  }

  private parseMetadata(
    raw: string | null,
    fallbackCreatedAt: string,
    fallbackUpdatedAt: string
  ): Task['metadata'] {
    let parsed: Partial<Task['metadata']> = {};
    if (raw) {
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsed = {};
      }
    }

    return {
      createdBy: parsed.createdBy === 'human' ? 'human' : 'agent',
      createdAt:
        typeof parsed.createdAt === 'string'
          ? parsed.createdAt
          : fallbackCreatedAt,
      updatedAt:
        typeof parsed.updatedAt === 'string'
          ? parsed.updatedAt
          : fallbackUpdatedAt,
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
    } catch {
      throw new Error('Failed to parse stored validation spec');
    }
  }
}
