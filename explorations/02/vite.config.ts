import { defineConfig } from 'vite';

export default defineConfig({
  // Dev server config
  server: {
    port: 5173,
    proxy: {
      // Proxy API requests to Elysia backend
      '/api': {
        target: 'http://localhost:3011',
        changeOrigin: true,
      },
      // Proxy storage artifacts
      '/storage': {
        target: 'http://localhost:3011',
        changeOrigin: true,
      },
    },
  },

  // Build config
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: true,
    // Generate manifest for potential SSR
    manifest: false,
  },

  // Resolve config
  resolve: {
    alias: {
      '@': '/src',
    },
  },
});
