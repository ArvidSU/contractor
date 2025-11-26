import Docker from 'dockerode';
import { Task, ValidationResult } from '../types';
import * as path from 'path';

export class ValidationRunner {
    private docker: Docker;
    private baseImage = 'node:18-alpine';

    constructor() {
        this.docker = new Docker();
    }

    /**
     * Run validation for a task.
     * @param task The task to validate
     * @param hostWorkspacePath The path to the workspace ON THE HOST machine (not inside this container)
     */
    async run(task: Task, hostWorkspacePath: string): Promise<ValidationResult> {
        const spec = task.validation;
        const startTime = Date.now();

        console.error(`[ValidationRunner] Running validation type: ${spec.type}`);
        console.error(`[ValidationRunner] Host workspace path: ${hostWorkspacePath}`);

        try {
            let partialResult: Omit<ValidationResult, 'timestamp'>;

            switch (spec.type) {
                case 'command':
                    partialResult = await this.runCommandValidation(spec.spec, hostWorkspacePath);
                    break;
                case 'file_assert':
                    partialResult = await this.runFileAssertValidationInDocker(spec.spec, hostWorkspacePath);
                    break;
                case 'test_suite':
                    partialResult = await this.runTestSuiteValidation(spec.spec, hostWorkspacePath);
                    break;
                case 'http':
                    partialResult = await this.runHttpValidation(spec.spec);
                    break;
                default:
                    throw new Error(`Validation type ${(spec as any).type} not implemented yet`);
            }

            return {
                ...partialResult,
                timestamp: new Date().toISOString(),
            };
        } catch (error: any) {
            return {
                success: false,
                exitCode: -1,
                stdout: '',
                stderr: error.message,
                durationMs: Date.now() - startTime,
                timestamp: new Date().toISOString(),
            };
        }
    }

    /**
     * Run a command validation inside a Docker container
     */
    private async runCommandValidation(
        spec: { cmd: string[]; cwd?: string; timeoutSec?: number },
        hostWorkspacePath: string
    ): Promise<Omit<ValidationResult, 'timestamp'>> {
        const workingDir = spec.cwd ? path.posix.join('/workspace', spec.cwd) : '/workspace';
        return this.runInContainer({
            cmd: spec.cmd,
            workingDir,
            hostWorkspacePath,
            timeoutSec: spec.timeoutSec,
        });
    }

    /**
     * Run file assertions inside a Docker container.
     * This generates a shell script that performs all the checks.
     */
    private async runFileAssertValidationInDocker(
        spec: { 
            exists?: string[]; 
            notEmpty?: string[]; 
            checksum?: { path: string; sha256: string }; 
            matchesRegex?: { path: string; pattern: string }[] 
        },
        hostWorkspacePath: string
    ): Promise<Omit<ValidationResult, 'timestamp'>> {
        // Build a shell script that performs all assertions
        const checks: string[] = [];
        checks.push('#!/bin/sh');
        checks.push('cd /workspace');
        checks.push('FAILURES=""');
        checks.push('');

        // Check exists
        if (spec.exists) {
            for (const file of spec.exists) {
                const safeFile = this.shellEscape(file);
                checks.push(`if [ ! -e ${safeFile} ]; then FAILURES="$FAILURES\\nFile not found: ${file}"; fi`);
            }
        }

        // Check notEmpty
        if (spec.notEmpty) {
            for (const file of spec.notEmpty) {
                const safeFile = this.shellEscape(file);
                checks.push(`if [ ! -e ${safeFile} ]; then FAILURES="$FAILURES\\nFile not found: ${file}";`);
                checks.push(`elif [ -d ${safeFile} ]; then FAILURES="$FAILURES\\nExpected file but found directory: ${file}";`);
                checks.push(`elif [ ! -s ${safeFile} ]; then FAILURES="$FAILURES\\nFile is empty: ${file}"; fi`);
            }
        }

        // Check checksum
        if (spec.checksum) {
            const safeFile = this.shellEscape(spec.checksum.path);
            const expectedHash = spec.checksum.sha256;
            checks.push(`if [ ! -f ${safeFile} ]; then FAILURES="$FAILURES\\nFile not found: ${spec.checksum.path}";`);
            checks.push(`else`);
            checks.push(`  ACTUAL_HASH=$(sha256sum ${safeFile} | cut -d' ' -f1)`);
            checks.push(`  if [ "$ACTUAL_HASH" != "${expectedHash}" ]; then FAILURES="$FAILURES\\nChecksum mismatch for ${spec.checksum.path}"; fi`);
            checks.push(`fi`);
        }

        // Check matchesRegex
        if (spec.matchesRegex) {
            for (const { path: filePath, pattern } of spec.matchesRegex) {
                const safeFile = this.shellEscape(filePath);
                // Use grep -E for extended regex
                const safePattern = pattern.replace(/'/g, "'\\''");
                checks.push(`if [ ! -f ${safeFile} ]; then FAILURES="$FAILURES\\nFile not found: ${filePath}";`);
                checks.push(`elif ! grep -qE '${safePattern}' ${safeFile}; then FAILURES="$FAILURES\\nRegex '${pattern}' did not match ${filePath}"; fi`);
            }
        }

        // Final result
        checks.push('');
        checks.push('if [ -n "$FAILURES" ]; then');
        checks.push('  printf "%b\\n" "$FAILURES" >&2');
        checks.push('  exit 1');
        checks.push('else');
        checks.push('  echo "All file assertions passed"');
        checks.push('  exit 0');
        checks.push('fi');

        const script = checks.join('\n');
        console.error(`[ValidationRunner] File assert script:\n${script}`);

        return this.runInContainer({
            cmd: ['sh', '-c', script],
            workingDir: '/workspace',
            hostWorkspacePath,
            timeoutSec: 30,
        });
    }

    /**
     * Run test suite validation
     */
    private async runTestSuiteValidation(
        spec: { framework: 'pytest' | 'jest' | 'mocha'; pattern: string; cwd?: string },
        hostWorkspacePath: string
    ): Promise<Omit<ValidationResult, 'timestamp'>> {
        const workingDir = spec.cwd ? path.posix.join('/workspace', spec.cwd) : '/workspace';
        
        let cmd: string[];
        let image = this.baseImage;

        switch (spec.framework) {
            case 'jest':
                cmd = ['npx', 'jest', '--testPathPattern', spec.pattern, '--passWithNoTests'];
                break;
            case 'mocha':
                cmd = ['npx', 'mocha', spec.pattern];
                break;
            case 'pytest':
                image = 'python:3.11-alpine';
                cmd = ['python', '-m', 'pytest', spec.pattern, '-v'];
                break;
            default:
                throw new Error(`Unknown test framework: ${spec.framework}`);
        }

        return this.runInContainer({
            cmd,
            workingDir,
            hostWorkspacePath,
            timeoutSec: 300,
            image,
        });
    }

    /**
     * Run HTTP validation
     */
    private async runHttpValidation(
        spec: { method: string; url: string; expectStatus: number; expectJsonSchema?: object; timeoutSec?: number }
    ): Promise<Omit<ValidationResult, 'timestamp'>> {
        // Build a curl command to test the endpoint
        const script = `
            STATUS=$(curl -s -o /dev/null -w '%{http_code}' -X ${spec.method} '${spec.url}')
            if [ "$STATUS" = "${spec.expectStatus}" ]; then
                echo "HTTP check passed: got status $STATUS"
                exit 0
            else
                echo "HTTP check failed: expected ${spec.expectStatus}, got $STATUS" >&2
                exit 1
            fi
        `;

        return this.runInContainer({
            cmd: ['sh', '-c', script],
            workingDir: '/',
            hostWorkspacePath: '/tmp', // Dummy, not used for HTTP
            timeoutSec: spec.timeoutSec || 30,
            image: 'curlimages/curl:latest',
            networkMode: 'host',
        });
    }

    /**
     * Helper to run a command in a Docker container with the workspace mounted
     */
    private async runInContainer(opts: {
        cmd: string[];
        workingDir: string;
        hostWorkspacePath: string;
        timeoutSec?: number;
        image?: string;
        networkMode?: string;
    }): Promise<Omit<ValidationResult, 'timestamp'>> {
        const startTime = Date.now();
        const image = opts.image || this.baseImage;
        const timeoutMs = (opts.timeoutSec || 60) * 1000;

        console.error(`[ValidationRunner] Creating container with image: ${image}`);
        console.error(`[ValidationRunner] Command: ${opts.cmd.join(' ')}`);
        console.error(`[ValidationRunner] Bind mount: ${opts.hostWorkspacePath}:/workspace:ro`);

        // Pull image if needed
        try {
            await this.docker.getImage(image).inspect();
        } catch {
            console.error(`[ValidationRunner] Pulling image: ${image}`);
            await new Promise<void>((resolve, reject) => {
                this.docker.pull(image, (err: any, stream: any) => {
                    if (err) return reject(err);
                    this.docker.modem.followProgress(stream, (err: any) => {
                        if (err) reject(err);
                        else resolve();
                    });
                });
            });
        }

        const hostConfig: Docker.ContainerCreateOptions['HostConfig'] = {
            Binds: [`${opts.hostWorkspacePath}:/workspace:ro`],
            AutoRemove: true,
        };

        if (opts.networkMode) {
            hostConfig.NetworkMode = opts.networkMode;
        }

        const container = await this.docker.createContainer({
            Image: image,
            Cmd: opts.cmd,
            WorkingDir: opts.workingDir,
            HostConfig: hostConfig,
            Tty: false,
        });

        const logStream = await container.attach({ stream: true, stdout: true, stderr: true });
        const stdoutChunks: Buffer[] = [];
        const stderrChunks: Buffer[] = [];

        container.modem.demuxStream(
            logStream,
            { write: (chunk: Buffer) => stdoutChunks.push(Buffer.from(chunk)) },
            { write: (chunk: Buffer) => stderrChunks.push(Buffer.from(chunk)) }
        );
        logStream.resume();

        const waitPromise = container.wait();
        let timeoutHandle: NodeJS.Timeout | undefined;
        const timeoutPromise = new Promise<never>((_, reject) => {
            timeoutHandle = setTimeout(async () => {
                try {
                    await container.kill({ signal: 'SIGKILL' });
                } catch (err) {
                    // ignore
                }
                reject(new Error('Validation timed out'));
            }, timeoutMs);
        });

        const logFinished = new Promise<void>((resolve) => {
            logStream.once('end', resolve);
            logStream.once('close', resolve);
        });

        await container.start();

        let waitResult: { StatusCode: number };
        try {
            waitResult = await Promise.race([waitPromise, timeoutPromise]);
        } finally {
            if (timeoutHandle) {
                clearTimeout(timeoutHandle);
            }
            (logStream as any).destroy?.();
            await logFinished.catch(() => {});
            await waitPromise.catch(() => {});
        }

        const durationMs = Date.now() - startTime;
        const stdout = Buffer.concat(stdoutChunks).toString('utf8');
        const stderr = Buffer.concat(stderrChunks).toString('utf8');

        console.error(`[ValidationRunner] Container exited with code: ${waitResult.StatusCode}`);
        console.error(`[ValidationRunner] stdout: ${stdout.substring(0, 500)}`);
        console.error(`[ValidationRunner] stderr: ${stderr.substring(0, 500)}`);

        return {
            success: waitResult.StatusCode === 0,
            exitCode: waitResult.StatusCode,
            stdout,
            stderr,
            durationMs,
        };
    }

    /**
     * Escape a string for safe use in shell commands
     */
    private shellEscape(str: string): string {
        return `'${str.replace(/'/g, "'\\''")}'`;
    }
}
