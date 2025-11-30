import { ProjectManager } from '../ProjectManager';

// Mock PrismaClient
jest.mock('@prisma/client', () => {
  const mockPrismaClient = {
    project: {
      create: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    task: {
      updateMany: jest.fn(),
      delete: jest.fn(),
    },
    validationResult: {
      deleteMany: jest.fn(),
    },
    validationHistory: {
      deleteMany: jest.fn(),
    },
    $transaction: jest.fn(),
  };

  return {
    PrismaClient: jest.fn(() => mockPrismaClient),
  };
});

describe('ProjectManager', () => {
  let projectManager: ProjectManager;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let mockPrisma: any;

  beforeEach(async () => {
    jest.clearAllMocks();
    const module = await import('@prisma/client');
    mockPrisma = new module.PrismaClient();
    projectManager = new ProjectManager(mockPrisma);
  });

  describe('createProject', () => {
    it('should create a project with all parameters', async () => {
      const mockProject = {
        id: 'test-id-123',
        name: 'Test Project',
        description: 'A test project description',
        defaultValidation: null,
        metadata: JSON.stringify({
          createdBy: 'agent',
          createdAt: '2025-01-01T00:00:00.000Z',
          updatedAt: '2025-01-01T00:00:00.000Z',
        }),
        createdAt: new Date('2025-01-01T00:00:00.000Z'),
        updatedAt: new Date('2025-01-01T00:00:00.000Z'),
      };

      mockPrisma.project.create.mockResolvedValue(mockProject);

      const result = await projectManager.createProject(
        'Test Project',
        'A test project description',
        'agent'
      );

      expect(mockPrisma.project.create).toHaveBeenCalledWith({
        data: {
          name: 'Test Project',
          description: 'A test project description',
          defaultValidation: null,
          metadata: expect.any(String),
        },
      });

      expect(result.id).toBe('test-id-123');
      expect(result.name).toBe('Test Project');
      expect(result.description).toBe('A test project description');
    });

    it('should return project with correct metadata for agent', async () => {
      const mockProject = {
        id: 'test-id-456',
        name: 'Agent Project',
        description: 'Created by agent',
        defaultValidation: null,
        metadata: JSON.stringify({
          createdBy: 'agent',
          createdAt: '2025-01-01T00:00:00.000Z',
          updatedAt: '2025-01-01T00:00:00.000Z',
        }),
        createdAt: new Date('2025-01-01T00:00:00.000Z'),
        updatedAt: new Date('2025-01-01T00:00:00.000Z'),
      };

      mockPrisma.project.create.mockResolvedValue(mockProject);

      const result = await projectManager.createProject(
        'Agent Project',
        'Created by agent',
        'agent'
      );

      expect(result.metadata.createdBy).toBe('agent');
      expect(result.metadata.createdAt).toBeDefined();
      expect(result.metadata.updatedAt).toBeDefined();
    });

    it('should return project with correct metadata for human', async () => {
      const mockProject = {
        id: 'test-id-789',
        name: 'Human Project',
        description: 'Created by human',
        defaultValidation: null,
        metadata: JSON.stringify({
          createdBy: 'human',
          createdAt: '2025-01-01T00:00:00.000Z',
          updatedAt: '2025-01-01T00:00:00.000Z',
        }),
        createdAt: new Date('2025-01-01T00:00:00.000Z'),
        updatedAt: new Date('2025-01-01T00:00:00.000Z'),
      };

      mockPrisma.project.create.mockResolvedValue(mockProject);

      const result = await projectManager.createProject(
        'Human Project',
        'Created by human',
        'human'
      );

      expect(result.metadata.createdBy).toBe('human');
      expect(result.metadata.createdAt).toBeDefined();
      expect(result.metadata.updatedAt).toBeDefined();
    });

    it('should default createdBy to agent when not specified', async () => {
      const mockProject = {
        id: 'test-id-default',
        name: 'Default Project',
        description: 'Default creator',
        defaultValidation: null,
        metadata: JSON.stringify({
          createdBy: 'agent',
          createdAt: '2025-01-01T00:00:00.000Z',
          updatedAt: '2025-01-01T00:00:00.000Z',
        }),
        createdAt: new Date('2025-01-01T00:00:00.000Z'),
        updatedAt: new Date('2025-01-01T00:00:00.000Z'),
      };

      mockPrisma.project.create.mockResolvedValue(mockProject);

      const _result = await projectManager.createProject(
        'Default Project',
        'Default creator'
      );

      // Verify the metadata was created with 'agent' as default
      const createCall = mockPrisma.project.create.mock.calls[0][0];
      const metadataJson = JSON.parse(createCall.data.metadata);
      expect(metadataJson.createdBy).toBe('agent');
    });
  });

  describe('getProject', () => {
    // Placeholder for getProject tests
    it('should be defined', () => {
      expect(projectManager.getProject).toBeDefined();
    });
  });

  describe('listProjects', () => {
    // Placeholder for listProjects tests
    it('should be defined', () => {
      expect(projectManager.listProjects).toBeDefined();
    });
  });

  describe('updateProject', () => {
    // Placeholder for updateProject tests
    it('should be defined', () => {
      expect(projectManager.updateProject).toBeDefined();
    });
  });

  describe('deleteProject', () => {
    // Placeholder for deleteProject tests
    it('should be defined', () => {
      expect(projectManager.deleteProject).toBeDefined();
    });
  });
});
