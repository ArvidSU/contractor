import { z } from 'zod';

export interface Project {
  id: string;
  name: string;
  description: string;
  /** Optional default validation that runs before every task validation in this project */
  defaultValidation?: ValidationSpec;
  metadata: {
    createdBy: 'agent' | 'human';
    createdAt: string;
    updatedAt: string;
  };
  taskSummary?: {
    total: number;
    draft: number;
    approved: number;
    in_progress: number;
    passed: number;
    failed: number;
  };
}

export interface Task {
  id: string;
  title: string;
  description: string;
  state: 'draft' | 'approved' | 'in_progress' | 'passed' | 'failed';
  /** Computed: 'draft' if state is 'draft', otherwise 'locked' */
  validatorState: 'draft' | 'locked';
  validation: ValidationSpec;
  validationHistory: ValidationSpecRevision[];
  lastResult?: ValidationResult;
  projectId?: string;
  dependsOn?: string[];
  metadata: {
    createdBy: 'agent' | 'human';
    createdAt: string;
    updatedAt: string;
  };
}

export interface ValidationSpecRevision {
  id: string;
  taskId: string;
  spec: ValidationSpec;
  createdAt: string;
}

export type ValidationSpec =
  | CommandValidation
  | FileAssertValidation
  | TestSuiteValidation
  | HttpValidation;

export interface CommandValidation {
  type: 'command';
  spec: {
    cmd: string[];
    cwd?: string;
    timeoutSec?: number;
  };
}

export interface FileAssertValidation {
  type: 'file_assert';
  spec: {
    exists?: string[];
    notEmpty?: string[];
    checksum?: { path: string; sha256: string };
    matchesRegex?: { path: string; pattern: string }[];
  };
}

export interface TestSuiteValidation {
  type: 'test_suite';
  spec: {
    framework: 'pytest' | 'jest' | 'mocha';
    pattern: string;
    cwd?: string;
  };
}

export interface HttpValidation {
  type: 'http';
  spec: {
    method: string;
    url: string;
    expectStatus: number;
    expectJsonSchema?: object;
    timeoutSec?: number;
  };
}

export interface ValidationResult {
  success: boolean;
  exitCode?: number;
  stdout?: string;
  stderr?: string;
  durationMs: number;
  timestamp: string;
}

const commandValidationSchema = z.object({
  type: z.literal('command'),
  spec: z.object({
    cmd: z.array(z.string()).min(1),
    cwd: z.string().optional(),
    timeoutSec: z.number().int().positive().optional(),
  }),
});

const fileAssertValidationSchema = z.object({
  type: z.literal('file_assert'),
  spec: z.object({
    exists: z.array(z.string()).optional(),
    notEmpty: z.array(z.string()).optional(),
    checksum: z
      .object({ path: z.string(), sha256: z.string().length(64) })
      .optional(),
    matchesRegex: z
      .array(z.object({ path: z.string(), pattern: z.string() }))
      .optional(),
  }),
});

const testSuiteValidationSchema = z.object({
  type: z.literal('test_suite'),
  spec: z.object({
    framework: z.enum(['pytest', 'jest', 'mocha']),
    pattern: z.string(),
    cwd: z.string().optional(),
  }),
});

const httpValidationSchema = z.object({
  type: z.literal('http'),
  spec: z.object({
    method: z.string(),
    url: z.string().url(),
    expectStatus: z.number().int(),
    expectJsonSchema: z.any().optional(),
    timeoutSec: z.number().int().positive().optional(),
  }),
});

export const ValidationSpecSchema = z.discriminatedUnion('type', [
  commandValidationSchema,
  fileAssertValidationSchema,
  testSuiteValidationSchema,
  httpValidationSchema,
]);
