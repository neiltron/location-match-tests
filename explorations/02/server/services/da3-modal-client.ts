import { appendFile, copyFile, mkdir, writeFile } from 'fs/promises';
import { existsSync } from 'fs';
import { join, resolve } from 'path';
import { storage } from './storage';

export class DA3ModalClientError extends Error {
  constructor(
    message: string,
    public readonly code: 'MODAL_NOT_FOUND' | 'RUN_FAILED' | 'ARTIFACT_MISSING'
  ) {
    super(message);
    this.name = 'DA3ModalClientError';
  }
}

async function appendStreamToFile(prefix: string, stream: ReadableStream<Uint8Array>, path: string) {
  await appendFile(path, `\n\n## ${prefix}\n`);
  const reader = stream.getReader();
  const decoder = new TextDecoder();

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      await appendFile(path, decoder.decode(value, { stream: true }));
    }
  }
}

export class DA3ModalClient {
  private resolveModalAppPath(): string {
    const configured = process.env.DA3_MODAL_APP_PATH;
    if (configured) return resolve(configured);

    // Default local dev location
    return resolve(
      process.env.HOME || '',
      'projects/Depth-Anything-3/modal-pipeline/modal_app.py'
    );
  }

  async submitRun(runId: string, options?: { processRes?: number; batchSize?: number; batchOverlap?: number }) {
    const modalAppPath = this.resolveModalAppPath();
    const { runDir, imagesDir, predictionsPath } = storage.getRunPaths(runId);

    if (!existsSync(modalAppPath)) {
      throw new DA3ModalClientError(
        `DA3 Modal app not found at ${modalAppPath}. Set DA3_MODAL_APP_PATH to override.`,
        'MODAL_NOT_FOUND'
      );
    }

    // Ensure run dir exists
    await mkdir(runDir, { recursive: true });

    const args = [
      'run',
      modalAppPath,
      '--input-path',
      imagesDir,
      '--output-dir',
      runDir,
    ];

    if (options?.processRes) {
      args.push('--process-res', String(options.processRes));
    }
    if (options?.batchSize) {
      args.push('--batch-size', String(options.batchSize));
    }
    if (options?.batchOverlap) {
      args.push('--batch-overlap', String(options.batchOverlap));
    }

    const logPath = join(runDir, 'modal.log');
    await writeFile(logPath, `# modal run log\n\ncmd: modal ${args.join(' ')}\n`);

    let exitCode = 0;

    try {
      const proc = Bun.spawn(['modal', ...args], {
        stdout: 'pipe',
        stderr: 'pipe',
        env: process.env,
      });

      await Promise.all([
        appendStreamToFile('stdout', proc.stdout, logPath),
        appendStreamToFile('stderr', proc.stderr, logPath),
      ]);

      exitCode = await proc.exited;
    } catch (error) {
      exitCode = 1;
      await appendFile(
        logPath,
        `\n\n[spawn error] ${error instanceof Error ? error.message : String(error)}\n`
      );
    }

    if (exitCode !== 0) {
      throw new DA3ModalClientError(
        `modal run failed (exit ${exitCode}). See ${logPath}`,
        'RUN_FAILED'
      );
    }

    // Normalize NPZ artifact location for the existing API/UI expectations.
    const da3NpZPath = join(runDir, 'exports', 'mini_npz', 'results.npz');
    if (!existsSync(da3NpZPath)) {
      throw new DA3ModalClientError(
        `DA3 NPZ missing at ${da3NpZPath}. See ${logPath}`,
        'ARTIFACT_MISSING'
      );
    }

    await copyFile(da3NpZPath, predictionsPath);
  }
}

export const da3ModalClient = new DA3ModalClient();
