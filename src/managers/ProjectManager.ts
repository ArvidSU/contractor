import { PrismaClient } from '@prisma/client';
import type { Project, ValidationSpec } from '../types';

// Type alias for Prisma Project model
type PrismaProject = {
  id: string;
  name: string;
  description: string;
  defaultValidation: string | null;
  metadata: string;
  createdAt: Date;
  updatedAt: Date;
};

export class ProjectManager {
  private prisma: PrismaClient;

  constructor(prisma?: PrismaClient) {
    this.prisma = prisma ?? new PrismaClient();
  }

  async createProject(
    name: string,
    description: string,
    createdBy: 'agent' | 'human' = 'agent',
    defaultValidation?: ValidationSpec
  ): Promise<Project> {
    const project = await this.prisma.project.create({
      data: {
        name,
        description,
        defaultValidation: defaultValidation
          ? JSON.stringify(defaultValidation)
          : null,
        metadata: JSON.stringify({
          createdBy,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        }),
      },
    });
    return this.mapToProject(project);
  }

  async getProject(id: string): Promise<Project | null> {
    const project = await this.prisma.project.findUnique({
      where: { id },
      include: {
        tasks: {
          select: { state: true },
        },
      },
    });

    if (!project) return null;

    return this.mapToProject(project, project.tasks);
  }

  async listProjects(): Promise<Project[]> {
    const projects = await this.prisma.project.findMany({
      include: {
        tasks: {
          select: { state: true },
        },
      },
      orderBy: { updatedAt: 'desc' },
    });

    return projects.map((p) => this.mapToProject(p, p.tasks));
  }

  async updateProject(
    id: string,
    updates: {
      name?: string;
      description?: string;
      defaultValidation?: ValidationSpec | null;
    }
  ): Promise<Project> {
    const project = await this.prisma.project.findUnique({ where: { id } });
    if (!project) throw new Error('Project not found');

    const metadata = this.markMetadataUpdated(
      this.parseMetadata(
        project.metadata,
        project.createdAt.toISOString(),
        project.updatedAt.toISOString()
      )
    );

    // Handle defaultValidation: undefined = keep current, null = clear, object = set
    let defaultValidationData: string | null | undefined = undefined;
    if (updates.defaultValidation === null) {
      defaultValidationData = null;
    } else if (updates.defaultValidation !== undefined) {
      defaultValidationData = JSON.stringify(updates.defaultValidation);
    }

    const updated = await this.prisma.project.update({
      where: { id },
      data: {
        ...(updates.name !== undefined && { name: updates.name }),
        ...(updates.description !== undefined && {
          description: updates.description,
        }),
        ...(defaultValidationData !== undefined && {
          defaultValidation: defaultValidationData,
        }),
        metadata: JSON.stringify(metadata),
      },
      include: {
        tasks: {
          select: { state: true },
        },
      },
    });

    return this.mapToProject(updated, updated.tasks);
  }

  async deleteProject(id: string, cascade: boolean = false): Promise<void> {
    const project = await this.prisma.project.findUnique({
      where: { id },
      include: { tasks: true },
    });
    if (!project) throw new Error('Project not found');

    if (cascade) {
      // Delete all tasks and their related records, then delete project
      await this.prisma.$transaction(async (tx) => {
        for (const task of project.tasks) {
          await tx.validationResult.deleteMany({ where: { taskId: task.id } });
          await tx.validationHistory.deleteMany({ where: { taskId: task.id } });
          await tx.task.delete({ where: { id: task.id } });
        }
        await tx.project.delete({ where: { id } });
      });
    } else {
      // Orphan tasks (set projectId to null) then delete project
      await this.prisma.$transaction([
        this.prisma.task.updateMany({
          where: { projectId: id },
          data: { projectId: null },
        }),
        this.prisma.project.delete({ where: { id } }),
      ]);
    }
  }

  async getProjectTasks(
    projectId: string
  ): Promise<{ id: string; title: string; state: string }[]> {
    const tasks = await this.prisma.task.findMany({
      where: { projectId },
      select: { id: true, title: true, state: true },
      orderBy: { createdAt: 'asc' },
    });
    return tasks;
  }

  private mapToProject(
    prismaProject: PrismaProject,
    tasks?: { state: string }[]
  ): Project {
    const metadata = this.parseMetadata(
      prismaProject.metadata,
      prismaProject.createdAt.toISOString(),
      prismaProject.updatedAt.toISOString()
    );

    const taskSummary = tasks ? this.computeTaskSummary(tasks) : undefined;

    // Parse defaultValidation if present
    let defaultValidation: ValidationSpec | undefined;
    if (prismaProject.defaultValidation) {
      try {
        defaultValidation = JSON.parse(
          prismaProject.defaultValidation
        ) as ValidationSpec;
      } catch {
        defaultValidation = undefined;
      }
    }

    return {
      id: prismaProject.id,
      name: prismaProject.name,
      description: prismaProject.description,
      defaultValidation,
      metadata,
      taskSummary,
    };
  }

  private computeTaskSummary(
    tasks: { state: string }[]
  ): Project['taskSummary'] {
    const summary = {
      total: tasks.length,
      draft: 0,
      approved: 0,
      in_progress: 0,
      passed: 0,
      failed: 0,
    };

    for (const task of tasks) {
      const state = task.state as keyof Omit<typeof summary, 'total'>;
      if (state in summary) {
        summary[state]++;
      }
    }

    return summary;
  }

  private parseMetadata(
    raw: string | null,
    fallbackCreatedAt: string,
    fallbackUpdatedAt: string
  ): Project['metadata'] {
    let parsed: Partial<Project['metadata']> = {};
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

  private markMetadataUpdated(
    metadata: Project['metadata']
  ): Project['metadata'] {
    return {
      ...metadata,
      updatedAt: new Date().toISOString(),
    };
  }
}
