import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultClientConditions, defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ORT_DIST_DIR = path.resolve(__dirname, 'node_modules/onnxruntime-web/dist');
const ORT_RUNTIME_FILES = [
  'ort-wasm-simd-threaded.jsep.wasm',
  'ort-wasm-simd-threaded.jsep.mjs',
] as const;

/**
 * Serves and emits ONNX Runtime Web's JSEP WASM + MJS runtime files under `ort/`
 * so `${import.meta.env.BASE_URL}ort/` works cleanly in dev, preview, and GitHub Pages subpaths.
 */
function onnxRuntimeWasmAssets(): Plugin {
  let outDir = 'dist';
  return {
    name: 'lumikeys-ort-wasm-assets',
    configResolved(config) {
      outDir = config.build.outDir;
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const rawUrl = (req.url || '').split('?')[0];
        const match = rawUrl.match(/(?:^|\/)ort\/(ort-wasm-simd-threaded\.jsep\.(?:wasm|mjs))$/);
        if (!match) return next();
        const filePath = path.join(ORT_DIST_DIR, match[1]);
        if (!fs.existsSync(filePath)) return next();
        res.setHeader(
          'Content-Type',
          match[1].endsWith('.wasm') ? 'application/wasm' : 'application/javascript; charset=utf-8',
        );
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        fs.createReadStream(filePath).pipe(res);
      });
    },
    writeBundle() {
      const targetDir = path.resolve(__dirname, outDir, 'ort');
      fs.mkdirSync(targetDir, { recursive: true });
      for (const file of ORT_RUNTIME_FILES) {
        const src = path.join(ORT_DIST_DIR, file);
        if (!fs.existsSync(src)) {
          throw new Error(`Missing ONNX Runtime asset: ${src}`);
        }
        fs.copyFileSync(src, path.join(targetDir, file));
      }
    },
  };
}

// GitHub Pages: https://giomarhuacho150.github.io/lumikeys/
export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss(), onnxRuntimeWasmAssets()],
  resolve: {
    dedupe: ['@tensorflow/tfjs'],
    conditions: ['onnxruntime-web-use-extern-wasm', ...defaultClientConditions],
  },
  worker: {
    format: 'es',
  },
  optimizeDeps: {
    exclude: ['onnxruntime-web'],
  },
  build: {
    target: 'es2020',
    chunkSizeWarningLimit: 1200,
  },
});
