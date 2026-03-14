import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  build: {
    target: 'es2022',
    outDir: 'dist',
    assetsDir: 'assets',
    rollupOptions: {
      output: {
        manualChunks: {
          simulation: [
            './src/core/TreeGenome.js',
            './src/simulation/GrowthEngine.js',
            './src/simulation/ClimateEngine.js',
            './src/simulation/PhenologySystem.js',
          ],
          rendering: [
            './src/geometry/MorphologyBuilder.js',
            './src/rendering/Renderer.js',
            './src/rendering/ParticleSystem.js',
          ],
        },
      },
    },
  },
  worker: {
    format: 'es',
  },
  assetsInclude: ['**/*.glsl'],
  optimizeDeps: {
    exclude: [],
  },
});
