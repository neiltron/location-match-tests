import { Elysia } from 'elysia';
import { cors } from '@elysiajs/cors';
import { staticPlugin } from '@elysiajs/static';
import { storage } from './services/storage';
import { da3ModalClient } from './services/da3-modal-client';
import { npzParser } from './services/npz-parser';
import type { CreateRunRequest, CreateRunResponse, VGGTRun, VGGTSettings } from './types';
import { defaultSettings } from './types';
import { basename, join } from 'path';
import { existsSync } from 'fs';

// Initialize storage
await storage.init();

const app = new Elysia()
  .use(cors())
  // In production, serve Vite build output from dist/
  // In development, Vite dev server handles static files (runs on port 5173)
  .use(staticPlugin({
    assets: process.env.NODE_ENV === 'production' ? 'dist' : 'public',
    prefix: '/'
  }))

  // Health check
  .get('/api/health', () => ({ status: 'ok', timestamp: new Date().toISOString() }))

  // Test Modal/DA3 integration (lightweight)
  .get('/api/test/da3-modal', async ({ set }) => {
    try {
      // Just validate the configured path exists; actual runs happen via /process
      const modalAppPath = process.env.DA3_MODAL_APP_PATH || `${process.env.HOME}/projects/Depth-Anything-3/modal-pipeline/modal_app.py`;
      const { existsSync } = await import('fs');
      if (!existsSync(modalAppPath)) {
        set.status = 500;
        return { ok: false, error: `DA3_MODAL_APP_PATH not found: ${modalAppPath}` };
      }

      return { ok: true, modalAppPath };
    } catch (error) {
      set.status = 500;
      return { ok: false, error: String(error) };
    }
  })

  /*
    NOTE: this copy (explorations/02) intentionally does NOT depend on
    HuggingFace/Gradio VGGT. explorations/01 preserves that path.
  */

  // List all runs
  .get('/api/runs', async () => {
    const runs = await storage.listRuns();

    const runsWithArtifacts = runs.map(run => ({
      ...run,
      artifacts: {
        glb: storage.artifactExists(run.runId, 'glb')
          ? `/api/runs/${run.runId}/artifacts/glb`
          : undefined,
        predictions: storage.artifactExists(run.runId, 'predictions')
          ? `/api/runs/${run.runId}/artifacts/predictions`
          : undefined,
      }
    }));

    return {
      runs: runsWithArtifacts,
      total: runsWithArtifacts.length
    };
  })

  // Create new run
  .post('/api/runs', async ({ body, set }) => {
    try {
      const { settings } = body as CreateRunRequest;

      // Merge with defaults
      const finalSettings = { ...defaultSettings, ...settings };

      // Create run
      const runId = storage.generateRunId();
      await storage.createRun(runId);

      // Initialize metadata
      const metadata: VGGTRun = {
        runId,
        status: 'queued',
        settings: finalSettings,
        images: [],
        requestedAt: new Date().toISOString(),
      };

      await storage.saveMetadata(runId, metadata);

      const response: CreateRunResponse = {
        runId,
        status: 'queued',
      };

      return response;
    } catch (error) {
      set.status = 500;
      return { error: 'Failed to create run', details: String(error) };
    }
  })

  // Upload images for a run
  .post('/api/runs/:runId/images', async ({ params, body, set }) => {
    try {
      const { runId } = params;
      const metadata = await storage.loadMetadata(runId);

      if (!metadata) {
        set.status = 404;
        return { error: 'Run not found' };
      }

      // Handle multipart form data
      const formData = body as Record<string, File>;
      const imageFiles = Object.values(formData).filter(f => f instanceof File);

      // Save images
      const savedImages: string[] = [];
      for (const file of imageFiles) {
        const buffer = Buffer.from(await file.arrayBuffer());
        await storage.saveImage(runId, file.name, buffer);
        savedImages.push(file.name);
      }

      // Update metadata
      metadata.images = savedImages.sort(); // Sort to maintain order
      metadata.status = 'uploading';
      await storage.saveMetadata(runId, metadata);

      return {
        runId,
        imagesUploaded: savedImages.length,
        images: savedImages
      };
    } catch (error) {
      set.status = 500;
      return { error: 'Failed to upload images', details: String(error) };
    }
  })

  // Get run status
  .get('/api/runs/:runId', async ({ params, set }) => {
    const { runId } = params;
    const metadata = await storage.loadMetadata(runId);

    if (!metadata) {
      set.status = 404;
      return { error: 'Run not found' };
    }

    // Check for artifacts
    metadata.artifacts = {
      glb: storage.artifactExists(runId, 'glb') ? `/api/runs/${runId}/artifacts/glb` : undefined,
      predictions: storage.artifactExists(runId, 'predictions') ? `/api/runs/${runId}/artifacts/predictions` : undefined,
    };

    return metadata;
  })

  // Serve uploaded images for a run
  .get('/api/runs/:runId/images/:filename', async ({ params, set }) => {
    const { runId, filename } = params;
    const metadata = await storage.loadMetadata(runId);

    if (!metadata) {
      set.status = 404;
      return { error: 'Run not found' };
    }

    const decoded = decodeURIComponent(filename);
    const safeName = basename(decoded);
    if (safeName !== decoded || !metadata.images.includes(safeName)) {
      set.status = 404;
      return { error: 'Image not found' };
    }

    const { imagesDir } = storage.getRunPaths(runId);
    const filepath = join(imagesDir, safeName);

    if (!existsSync(filepath)) {
      set.status = 404;
      return { error: 'Image not found' };
    }

    return new Response(Bun.file(filepath));
  })

  // List all runs
  .get('/api/runs', async () => {
    const runs = await storage.listRuns();

    const runsWithArtifacts = runs.map(run => ({
      ...run,
      artifacts: {
        glb: storage.artifactExists(run.runId, 'glb')
          ? `/api/runs/${run.runId}/artifacts/glb`
          : undefined,
        predictions: storage.artifactExists(run.runId, 'predictions')
          ? `/api/runs/${run.runId}/artifacts/predictions`
          : undefined,
      }
    }));

    return {
      runs: runsWithArtifacts,
      total: runsWithArtifacts.length
    };
  })

  // Download artifact
  .get('/api/runs/:runId/artifacts/:type', async ({ params, set }) => {
    const { runId, type } = params;

    if (type !== 'glb' && type !== 'predictions') {
      set.status = 400;
      return { error: 'Invalid artifact type' };
    }

    const paths = storage.getRunPaths(runId);
    const filepath = type === 'glb' ? paths.glbPath : paths.predictionsPath;

    if (!storage.artifactExists(runId, type)) {
      set.status = 404;
      return { error: 'Artifact not found' };
    }

    // Return file
    const file = Bun.file(filepath);
    return new Response(file);
  })

  // Get camera data from predictions.npz
  .get('/api/runs/:runId/cameras', async ({ params, set }) => {
    try {
      const { runId } = params;

      // Check if predictions.npz exists
      if (!storage.artifactExists(runId, 'predictions')) {
        set.status = 404;
        return { error: 'Predictions file not found for this run' };
      }

      // Get predictions path
      const paths = storage.getRunPaths(runId);

      // Parse NPZ file
      const cameraData = await npzParser.parsePredictions(paths.predictionsPath);

      return cameraData;
    } catch (error) {
      console.error(`[API] Failed to parse camera data:`, error);
      set.status = 500;
      return {
        error: 'Failed to parse camera data',
        details: error instanceof Error ? error.message : String(error)
      };
    }
  })

  // Re-run an existing job with updated settings
  .post('/api/runs/:runId/rerun', async ({ params, body, set }) => {
    try {
      const { runId: sourceRunId } = params;
      const sourceMetadata = await storage.loadMetadata(sourceRunId);

      if (!sourceMetadata) {
        set.status = 404;
        return { error: 'Source run not found' };
      }

      if (!sourceMetadata.images || sourceMetadata.images.length === 0) {
        set.status = 400;
        return { error: 'Source run has no images to reprocess' };
      }

      const providedSettings = (body as { settings?: Partial<VGGTSettings> }).settings;
      const finalSettings: VGGTSettings = {
        ...defaultSettings,
        ...sourceMetadata.settings,
        ...providedSettings,
      };

      const newRunId = storage.generateRunId();
      await storage.createRun(newRunId);

      const imageFilenames = await storage.copyRunImages(sourceRunId, newRunId);

      const metadata: VGGTRun = {
        runId: newRunId,
        status: 'queued',
        settings: finalSettings,
        images: imageFilenames,
        requestedAt: new Date().toISOString(),
        parentRunId: sourceRunId,
      };

      await storage.saveMetadata(newRunId, metadata);

      da3ModalClient.submitRun(newRunId, {
        processRes: finalSettings.process_res,
      }).catch(error => {
        console.error(`[API] Background rerun failed for run ${newRunId}:`, error);
      });

      return {
        runId: newRunId,
        status: 'processing',
        parentRunId: sourceRunId,
        images: imageFilenames.length,
      };
    } catch (error) {
      set.status = 500;
      return { error: 'Failed to re-run job', details: String(error) };
    }
  })

  // Process a run with DA3 (Modal)
  .post('/api/runs/:runId/process', async ({ params, set }) => {
    try {
      const { runId } = params;
      const metadata = await storage.loadMetadata(runId);

      if (!metadata) {
        set.status = 404;
        return { error: 'Run not found' };
      }

      if (metadata.images.length === 0) {
        set.status = 400;
        return { error: 'No images uploaded for this run' };
      }

      if (metadata.status !== 'uploading' && metadata.status !== 'queued') {
        set.status = 400;
        return { error: `Run is already ${metadata.status}` };
      }

      // Mark as processing
      metadata.status = 'processing';
      metadata.startedAt = new Date().toISOString();
      await storage.saveMetadata(runId, metadata);

      // Start processing asynchronously
      // Don't await - return immediately and let it run in background
      da3ModalClient.submitRun(runId, {
        processRes: metadata.settings.process_res,
      }).then(async () => {
        const updated = await storage.loadMetadata(runId);
        if (updated) {
          updated.status = 'completed';
          updated.finishedAt = new Date().toISOString();
          await storage.saveMetadata(runId, updated);
        }
      }).catch(async error => {
        console.error(`[API] Background processing failed for run ${runId}:`, error);
        const updated = await storage.loadMetadata(runId);
        if (updated) {
          updated.status = 'error';
          updated.finishedAt = new Date().toISOString();
          (updated as any).error = error instanceof Error ? error.message : String(error);
          await storage.saveMetadata(runId, updated);
        }
      });

      return {
        runId,
        status: 'processing',
        message: 'Processing started',
      };
    } catch (error) {
      set.status = 500;
      return { error: 'Failed to start processing', details: String(error) };
    }
  })

  .listen(Number(process.env.PORT || 3011));

console.log(`🚀 DA3 Explorer running at http://localhost:${app.server?.port}`);
console.log(`   API: http://localhost:${app.server?.port}/api`);
console.log(`   Static files: http://localhost:${app.server?.port}/`);
