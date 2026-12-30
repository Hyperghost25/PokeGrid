import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';

const keyPath = path.resolve(__dirname, '.cert/key.pem');
const certPath = path.resolve(__dirname, '.cert/cert.pem');
const httpsConfig =
  !process.env.VITE_NO_HTTPS && fs.existsSync(keyPath) && fs.existsSync(certPath)
    ? { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) }
    : undefined;

function attachSaveHandler(middlewares: { use: (path: string, fn: (req: IncomingMessage, res: ServerResponse, next: () => void) => void) => void }): void {
  middlewares.use('/api/admin/save-world', (req, res, next) => {
    if (req.method !== 'POST') {
      next();
      return;
    }
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        const parsed = JSON.parse(raw);
        if (!parsed || !Array.isArray(parsed.grid) || !Array.isArray(parsed.buildings)) {
          res.statusCode = 400;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ ok: false, error: 'Invalid world payload' }));
          return;
        }
        const compact = JSON.stringify(parsed);
        const publicTarget = path.resolve(__dirname, 'public/world.json');
        fs.writeFileSync(publicTarget, compact, 'utf8');
        const distDir = path.resolve(__dirname, 'dist');
        if (fs.existsSync(distDir)) {
          fs.writeFileSync(path.join(distDir, 'world.json'), compact, 'utf8');
        }
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            ok: true,
            buildings: parsed.buildings.length,
            trees: Array.isArray(parsed.trees) ? parsed.trees.length : 0,
          })
        );
      } catch (err) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ ok: false, error: String(err) }));
      }
    });
  });
}

function adminWorldPlugin(): Plugin {
  return {
    name: 'tilewalk-admin-save',
    configureServer(server) {
      attachSaveHandler(server.middlewares);
    },
    configurePreviewServer(server) {
      attachSaveHandler(server.middlewares);
    },
  };
}

const serverTarget = `http://127.0.0.1:${process.env.PORT || process.env.GAME_PORT || 5177}`;

export default defineConfig(({ mode }) => ({
  plugins: [adminWorldPlugin()],
  server: {
    port: 5173,
    host: '0.0.0.0',
    https: mode === 'http' ? undefined : httpsConfig,
    proxy: {
      '/ws': {
        target: serverTarget,
        ws: true,
      },
      '/api': {
        target: serverTarget,
      },
    },
  },
  preview: {
    port: mode === 'http' ? 4174 : 4173,
    host: '0.0.0.0',
    https: mode === 'http' ? undefined : httpsConfig,
    proxy: {
      '/ws': {
        target: serverTarget,
        ws: true,
      },
      '/api': {
        target: serverTarget,
      },
    },
  },
  build: {
    outDir: 'dist',
    assetsInlineLimit: 0,
  },
}));
