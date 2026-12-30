import fs from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vite';

const keyPath = path.resolve(__dirname, '.cert/key.pem');
const certPath = path.resolve(__dirname, '.cert/cert.pem');
const httpsConfig =
  !process.env.VITE_NO_HTTPS && fs.existsSync(keyPath) && fs.existsSync(certPath)
    ? { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) }
    : undefined;

const serverTarget = `http://127.0.0.1:${process.env.PORT || process.env.GAME_PORT || 5177}`;

export default defineConfig(({ mode }) => ({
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
