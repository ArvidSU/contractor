import { ValidationRunner } from '../ValidationRunner';
import type { Task, ValidationSpec } from '../../types';

// Mock dockerode
const mockWait = jest.fn();
const mockStart = jest.fn();
const mockAttach = jest.fn();
const mockKill = jest.fn();
const mockInspect = jest.fn();
const mockCreateContainer = jest.fn();
const mockGetImage = jest.fn();
const mockPull = jest.fn();
const mockFollowProgress = jest.fn();
const mockDemuxStream = jest.fn();

jest.mock('dockerode', () => {
  return jest.fn().mockImplementation(() => ({
    createContainer: mockCreateContainer,
    getImage: mockGetImage,
    pull: mockPull,
    modem: {
      followProgress: mockFollowProgress,
      demuxStream: mockDemuxStream,
    },
  }));
});

describe('ValidationRunner', () => {
  // Suppress console.error output during tests (used for MCP logging)
  let consoleErrorSpy: jest.SpyInstance;

  beforeAll(() => {
    consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterAll(() => {
    consoleErrorSpy.mockRestore();
  });
  let validationRunner: ValidationRunner;
  let mockLogStream: {
    resume: jest.Mock;
    once: jest.Mock;
    destroy?: jest.Mock;
  };
  let stdoutWriter: { write: (chunk: Buffer) => void };
  let stderrWriter: { write: (chunk: Buffer) => void };

  const createMockTask = (validation: ValidationSpec): Task => ({
    id: 'task-123',
    title: 'Test Task',
    description: 'A test task',
    state: 'approved',
    validatorState: 'locked',
    validation,
    validationHistory: [],
    metadata: {
      createdBy: 'agent',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
  });

  beforeEach(() => {
    jest.clearAllMocks();

    // Reset mock implementations
    mockLogStream = {
      resume: jest.fn(),
      once: jest.fn((event, callback) => {
        // Immediately resolve the stream end
        if (event === 'end' || event === 'close') {
          setImmediate(callback);
        }
      }),
      destroy: jest.fn(),
    };

    mockAttach.mockResolvedValue(mockLogStream);
    mockStart.mockResolvedValue(undefined);
    mockKill.mockResolvedValue(undefined);
    mockInspect.mockResolvedValue({ Id: 'image-123' });

    mockGetImage.mockReturnValue({
      inspect: mockInspect,
    });

    // Capture the stdout/stderr writers from demuxStream
    mockDemuxStream.mockImplementation((stream, stdout, stderr) => {
      stdoutWriter = stdout;
      stderrWriter = stderr;
    });

    mockCreateContainer.mockResolvedValue({
      attach: mockAttach,
      start: mockStart,
      wait: mockWait,
      kill: mockKill,
      modem: {
        demuxStream: mockDemuxStream,
      },
    });

    validationRunner = new ValidationRunner();
  });

  describe('Command Validation', () => {
    it('should pass when command exits with code 0', async () => {
      mockWait.mockResolvedValue({ StatusCode: 0 });

      const task = createMockTask({
        type: 'command',
        spec: { cmd: ['echo', 'hello'] },
      });

      // Simulate stdout output after container starts
      mockStart.mockImplementation(() => {
        setImmediate(() => {
          stdoutWriter.write(Buffer.from('hello\n'));
        });
        return Promise.resolve();
      });

      const result = await validationRunner.run(task, '/test/workspace');

      expect(result.success).toBe(true);
      expect(result.exitCode).toBe(0);
      expect(mockCreateContainer).toHaveBeenCalledWith(
        expect.objectContaining({
          Cmd: ['echo', 'hello'],
          WorkingDir: '/workspace',
          HostConfig: expect.objectContaining({
            Binds: ['/test/workspace:/workspace'],
          }),
        })
      );
    });

    it('should fail when command exits with non-zero code', async () => {
      mockWait.mockResolvedValue({ StatusCode: 1 });

      const task = createMockTask({
        type: 'command',
        spec: { cmd: ['false'] },
      });

      // Simulate stderr output
      mockStart.mockImplementation(() => {
        setImmediate(() => {
          stderrWriter.write(Buffer.from('Command failed\n'));
        });
        return Promise.resolve();
      });

      const result = await validationRunner.run(task, '/test/workspace');

      expect(result.success).toBe(false);
      expect(result.exitCode).toBe(1);
    });

    it('should use custom working directory when cwd is specified', async () => {
      mockWait.mockResolvedValue({ StatusCode: 0 });

      const task = createMockTask({
        type: 'command',
        spec: { cmd: ['ls'], cwd: 'src' },
      });

      await validationRunner.run(task, '/test/workspace');

      expect(mockCreateContainer).toHaveBeenCalledWith(
        expect.objectContaining({
          WorkingDir: '/workspace/src',
        })
      );
    });

    it('should handle command timeout', async () => {
      // Simulate a command that never completes - the timeout will kick in and kill the container
      let resolveWait: (value: { StatusCode: number }) => void;
      mockWait.mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveWait = resolve;
            // This will be rejected by the timeout before resolving
          })
      );

      // Mock kill to resolve the wait with a failure code
      mockKill.mockImplementation(() => {
        // Simulate container being killed - resolve wait promise
        setImmediate(() => resolveWait({ StatusCode: 137 }));
        return Promise.resolve();
      });

      const task = createMockTask({
        type: 'command',
        spec: { cmd: ['sleep', '100'], timeoutSec: 1 },
      });

      const result = await validationRunner.run(task, '/test/workspace');

      expect(result.success).toBe(false);
      expect(result.stderr).toContain('timed out');
    }, 15000);
  });

  describe('File Assert Validation', () => {
    it('should pass when file exists', async () => {
      mockWait.mockResolvedValue({ StatusCode: 0 });

      const task = createMockTask({
        type: 'file_assert',
        spec: { exists: ['package.json'] },
      });

      mockStart.mockImplementation(() => {
        setImmediate(() => {
          stdoutWriter.write(Buffer.from('All file assertions passed\n'));
        });
        return Promise.resolve();
      });

      const result = await validationRunner.run(task, '/test/workspace');

      expect(result.success).toBe(true);
      // Verify the shell script is being executed
      expect(mockCreateContainer).toHaveBeenCalledWith(
        expect.objectContaining({
          Cmd: ['sh', '-c', expect.stringContaining('package.json')],
        })
      );
    });

    it('should fail when file does not exist', async () => {
      mockWait.mockResolvedValue({ StatusCode: 1 });

      const task = createMockTask({
        type: 'file_assert',
        spec: { exists: ['nonexistent.file'] },
      });

      mockStart.mockImplementation(() => {
        setImmediate(() => {
          stderrWriter.write(Buffer.from('File not found: nonexistent.file\n'));
        });
        return Promise.resolve();
      });

      const result = await validationRunner.run(task, '/test/workspace');

      expect(result.success).toBe(false);
      expect(result.exitCode).toBe(1);
    });

    it('should pass when file is not empty', async () => {
      mockWait.mockResolvedValue({ StatusCode: 0 });

      const task = createMockTask({
        type: 'file_assert',
        spec: { notEmpty: ['README.md'] },
      });

      mockStart.mockImplementation(() => {
        setImmediate(() => {
          stdoutWriter.write(Buffer.from('All file assertions passed\n'));
        });
        return Promise.resolve();
      });

      const result = await validationRunner.run(task, '/test/workspace');

      expect(result.success).toBe(true);
    });

    it('should fail when file is empty', async () => {
      mockWait.mockResolvedValue({ StatusCode: 1 });

      const task = createMockTask({
        type: 'file_assert',
        spec: { notEmpty: ['empty.txt'] },
      });

      mockStart.mockImplementation(() => {
        setImmediate(() => {
          stderrWriter.write(Buffer.from('File is empty: empty.txt\n'));
        });
        return Promise.resolve();
      });

      const result = await validationRunner.run(task, '/test/workspace');

      expect(result.success).toBe(false);
    });

    it('should pass when regex matches file content', async () => {
      mockWait.mockResolvedValue({ StatusCode: 0 });

      const task = createMockTask({
        type: 'file_assert',
        spec: {
          matchesRegex: [{ path: 'package.json', pattern: '"name":\\s*"' }],
        },
      });

      mockStart.mockImplementation(() => {
        setImmediate(() => {
          stdoutWriter.write(Buffer.from('All file assertions passed\n'));
        });
        return Promise.resolve();
      });

      const result = await validationRunner.run(task, '/test/workspace');

      expect(result.success).toBe(true);
    });

    it('should fail when regex does not match', async () => {
      mockWait.mockResolvedValue({ StatusCode: 1 });

      const task = createMockTask({
        type: 'file_assert',
        spec: {
          matchesRegex: [
            { path: 'package.json', pattern: 'nonexistent-pattern' },
          ],
        },
      });

      mockStart.mockImplementation(() => {
        setImmediate(() => {
          stderrWriter.write(
            Buffer.from(
              "Regex 'nonexistent-pattern' did not match package.json\n"
            )
          );
        });
        return Promise.resolve();
      });

      const result = await validationRunner.run(task, '/test/workspace');

      expect(result.success).toBe(false);
    });

    it('should handle checksum validation', async () => {
      mockWait.mockResolvedValue({ StatusCode: 0 });

      const task = createMockTask({
        type: 'file_assert',
        spec: {
          checksum: {
            path: 'test.txt',
            sha256:
              'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
          },
        },
      });

      mockStart.mockImplementation(() => {
        setImmediate(() => {
          stdoutWriter.write(Buffer.from('All file assertions passed\n'));
        });
        return Promise.resolve();
      });

      const result = await validationRunner.run(task, '/test/workspace');

      expect(result.success).toBe(true);
      expect(mockCreateContainer).toHaveBeenCalledWith(
        expect.objectContaining({
          Cmd: ['sh', '-c', expect.stringContaining('sha256sum')],
        })
      );
    });
  });

  describe('Test Suite Validation', () => {
    it('should pass when jest tests pass', async () => {
      mockWait.mockResolvedValue({ StatusCode: 0 });

      const task = createMockTask({
        type: 'test_suite',
        spec: { framework: 'jest', pattern: '**/*.test.ts' },
      });

      mockStart.mockImplementation(() => {
        setImmediate(() => {
          stdoutWriter.write(Buffer.from('Tests: 5 passed, 5 total\n'));
        });
        return Promise.resolve();
      });

      const result = await validationRunner.run(task, '/test/workspace');

      expect(result.success).toBe(true);
      expect(mockCreateContainer).toHaveBeenCalledWith(
        expect.objectContaining({
          Cmd: expect.arrayContaining(['npx', 'jest']),
        })
      );
    });

    it('should fail when jest tests fail', async () => {
      mockWait.mockResolvedValue({ StatusCode: 1 });

      const task = createMockTask({
        type: 'test_suite',
        spec: { framework: 'jest', pattern: '**/*.test.ts' },
      });

      mockStart.mockImplementation(() => {
        setImmediate(() => {
          stderrWriter.write(Buffer.from('Tests: 2 failed, 5 total\n'));
        });
        return Promise.resolve();
      });

      const result = await validationRunner.run(task, '/test/workspace');

      expect(result.success).toBe(false);
      expect(result.exitCode).toBe(1);
    });

    it('should use pytest for Python tests', async () => {
      mockWait.mockResolvedValue({ StatusCode: 0 });

      const task = createMockTask({
        type: 'test_suite',
        spec: { framework: 'pytest', pattern: 'tests/' },
      });

      await validationRunner.run(task, '/test/workspace');

      expect(mockCreateContainer).toHaveBeenCalledWith(
        expect.objectContaining({
          Image: 'python:3.11-alpine',
          Cmd: expect.arrayContaining(['python', '-m', 'pytest']),
        })
      );
    });

    it('should use mocha for mocha tests', async () => {
      mockWait.mockResolvedValue({ StatusCode: 0 });

      const task = createMockTask({
        type: 'test_suite',
        spec: { framework: 'mocha', pattern: 'test/**/*.js' },
      });

      await validationRunner.run(task, '/test/workspace');

      expect(mockCreateContainer).toHaveBeenCalledWith(
        expect.objectContaining({
          Cmd: expect.arrayContaining(['npx', 'mocha']),
        })
      );
    });

    it('should use custom working directory for tests', async () => {
      mockWait.mockResolvedValue({ StatusCode: 0 });

      const task = createMockTask({
        type: 'test_suite',
        spec: {
          framework: 'jest',
          pattern: '**/*.test.ts',
          cwd: 'packages/core',
        },
      });

      await validationRunner.run(task, '/test/workspace');

      expect(mockCreateContainer).toHaveBeenCalledWith(
        expect.objectContaining({
          WorkingDir: '/workspace/packages/core',
        })
      );
    });
  });

  describe('HTTP Validation', () => {
    it('should pass when HTTP status matches expected', async () => {
      mockWait.mockResolvedValue({ StatusCode: 0 });

      const task = createMockTask({
        type: 'http',
        spec: {
          method: 'GET',
          url: 'http://localhost:3000/health',
          expectStatus: 200,
        },
      });

      mockStart.mockImplementation(() => {
        setImmediate(() => {
          stdoutWriter.write(
            Buffer.from('HTTP check passed: got status 200\n')
          );
        });
        return Promise.resolve();
      });

      const result = await validationRunner.run(task, '/test/workspace');

      expect(result.success).toBe(true);
      expect(mockCreateContainer).toHaveBeenCalledWith(
        expect.objectContaining({
          Image: 'curlimages/curl:latest',
          Cmd: ['sh', '-c', expect.stringContaining('curl')],
        })
      );
    });

    it('should fail when HTTP status does not match expected', async () => {
      mockWait.mockResolvedValue({ StatusCode: 1 });

      const task = createMockTask({
        type: 'http',
        spec: {
          method: 'GET',
          url: 'http://localhost:3000/health',
          expectStatus: 200,
        },
      });

      mockStart.mockImplementation(() => {
        setImmediate(() => {
          stderrWriter.write(
            Buffer.from('HTTP check failed: expected 200, got 500\n')
          );
        });
        return Promise.resolve();
      });

      const result = await validationRunner.run(task, '/test/workspace');

      expect(result.success).toBe(false);
    });

    it('should use host network mode for HTTP validation', async () => {
      mockWait.mockResolvedValue({ StatusCode: 0 });

      const task = createMockTask({
        type: 'http',
        spec: {
          method: 'POST',
          url: 'http://localhost:8080/api',
          expectStatus: 201,
        },
      });

      await validationRunner.run(task, '/test/workspace');

      expect(mockCreateContainer).toHaveBeenCalledWith(
        expect.objectContaining({
          HostConfig: expect.objectContaining({
            NetworkMode: 'host',
          }),
        })
      );
    });
  });

  describe('runWithDefault', () => {
    it('should run only task validation when no default validation', async () => {
      mockWait.mockResolvedValue({ StatusCode: 0 });

      const task = createMockTask({
        type: 'command',
        spec: { cmd: ['npm', 'test'] },
      });

      const result = await validationRunner.runWithDefault(
        task,
        '/test/workspace'
      );

      expect(result.success).toBe(true);
      expect(mockCreateContainer).toHaveBeenCalledTimes(1);
    });

    it('should run default validation before task validation', async () => {
      mockWait.mockResolvedValue({ StatusCode: 0 });

      const task = createMockTask({
        type: 'command',
        spec: { cmd: ['npm', 'test'] },
      });

      const defaultValidation: ValidationSpec = {
        type: 'command',
        spec: { cmd: ['npm', 'run', 'build'] },
      };

      mockStart.mockImplementation(() => {
        setImmediate(() => {
          stdoutWriter.write(Buffer.from('Build successful\n'));
        });
        return Promise.resolve();
      });

      const result = await validationRunner.runWithDefault(
        task,
        '/test/workspace',
        defaultValidation
      );

      expect(result.success).toBe(true);
      // Should have created containers for both validations
      expect(mockCreateContainer).toHaveBeenCalledTimes(2);
    });

    it('should skip task validation if default validation fails', async () => {
      // First call (default validation) fails
      mockWait.mockResolvedValueOnce({ StatusCode: 1 });

      const task = createMockTask({
        type: 'command',
        spec: { cmd: ['npm', 'test'] },
      });

      const defaultValidation: ValidationSpec = {
        type: 'command',
        spec: { cmd: ['npm', 'run', 'build'] },
      };

      mockStart.mockImplementation(() => {
        setImmediate(() => {
          stderrWriter.write(Buffer.from('Build failed\n'));
        });
        return Promise.resolve();
      });

      const result = await validationRunner.runWithDefault(
        task,
        '/test/workspace',
        defaultValidation
      );

      expect(result.success).toBe(false);
      expect(result.stderr).toContain('Default Validation Failed');
      expect(result.stderr).toContain('Task-specific validation was not run');
      // Should have only created one container (default validation only)
      expect(mockCreateContainer).toHaveBeenCalledTimes(1);
    });

    it('should combine output from both validations when both pass', async () => {
      mockWait.mockResolvedValue({ StatusCode: 0 });

      const task = createMockTask({
        type: 'command',
        spec: { cmd: ['npm', 'test'] },
      });

      const defaultValidation: ValidationSpec = {
        type: 'command',
        spec: { cmd: ['npm', 'run', 'build'] },
      };

      let callCount = 0;
      mockStart.mockImplementation(() => {
        callCount++;
        setImmediate(() => {
          if (callCount === 1) {
            stdoutWriter.write(Buffer.from('Build output\n'));
          } else {
            stdoutWriter.write(Buffer.from('Test output\n'));
          }
        });
        return Promise.resolve();
      });

      const result = await validationRunner.runWithDefault(
        task,
        '/test/workspace',
        defaultValidation
      );

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('Default Validation Output');
      expect(result.stdout).toContain('Task Validation Output');
    });
  });

  describe('Error Handling', () => {
    it('should handle Docker errors gracefully', async () => {
      mockCreateContainer.mockRejectedValue(
        new Error('Docker daemon not running')
      );

      const task = createMockTask({
        type: 'command',
        spec: { cmd: ['echo', 'hello'] },
      });

      const result = await validationRunner.run(task, '/test/workspace');

      expect(result.success).toBe(false);
      expect(result.exitCode).toBe(-1);
      expect(result.stderr).toContain('Docker daemon not running');
    });

    it('should pull image if not available locally', async () => {
      // First inspect fails (image not found)
      mockInspect.mockRejectedValueOnce(new Error('Image not found'));
      mockWait.mockResolvedValue({ StatusCode: 0 });

      // Mock pull to succeed
      mockPull.mockImplementation(
        (
          _image: string,
          callback: (err: Error | null, stream: object) => void
        ) => {
          const mockStream = {};
          callback(null, mockStream);
        }
      );
      mockFollowProgress.mockImplementation(
        (_stream: object, callback: (err: Error | null) => void) => {
          callback(null);
        }
      );

      const task = createMockTask({
        type: 'command',
        spec: { cmd: ['echo', 'hello'] },
      });

      const result = await validationRunner.run(task, '/test/workspace');

      expect(result.success).toBe(true);
      expect(mockPull).toHaveBeenCalled();
    });

    it('should return validation result with timestamp', async () => {
      mockWait.mockResolvedValue({ StatusCode: 0 });

      const task = createMockTask({
        type: 'command',
        spec: { cmd: ['echo', 'hello'] },
      });

      const result = await validationRunner.run(task, '/test/workspace');

      expect(result.timestamp).toBeDefined();
      expect(new Date(result.timestamp).getTime()).not.toBeNaN();
    });

    it('should track duration of validation', async () => {
      mockWait.mockImplementation(
        () =>
          new Promise((resolve) => {
            setTimeout(() => resolve({ StatusCode: 0 }), 50);
          })
      );

      const task = createMockTask({
        type: 'command',
        spec: { cmd: ['echo', 'hello'] },
      });

      const result = await validationRunner.run(task, '/test/workspace');

      expect(result.durationMs).toBeGreaterThanOrEqual(0);
    });
  });
});
