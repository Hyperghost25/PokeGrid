import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

import { createPokeGridServer } from '../../server/index.ts';
import type { EventConfig } from '../../shared/protocol.ts';
import { db } from './helpers.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');

const eventConfig = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'shared', 'eventConfig.json'), 'utf8')
) as EventConfig;

function rawGet(
  port: number,
  reqPath: string,
  headers: Record<string, string> = {},
  method = 'GET'
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: reqPath, method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

test('server serves br/gzip compression, long cache headers, ETag 304, HEAD, and nosniff', async () => {
  const tmpDir = fs.mkdtempSync(path.join(ROOT, 'server/data/tmp-spec12-'));
  const distDir = path.join(tmpDir, 'dist');
  fs.mkdirSync(path.join(distDir, 'assets', 'ui'), { recursive: true });
  fs.mkdirSync(path.join(distDir, 'wasm'), { recursive: true });

  const jsPayload = 'console.log("pokegrid bundle");\n'.repeat(200);
  const wasmPayload = Buffer.alloc(16 * 1024, 0x41);
  const pngPayload = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
  const htmlPayload = '<!doctype html><html><body>PokeGrid</body></html>';
  const swPayload = 'self.addEventListener("fetch", () => {});';

  fs.writeFileSync(path.join(distDir, 'index.html'), htmlPayload);
  fs.writeFileSync(path.join(distDir, 'sw.js'), swPayload);
  fs.writeFileSync(path.join(distDir, 'assets', 'index-AbCd1234.js'), jsPayload);
  fs.writeFileSync(path.join(distDir, 'wasm', 'firered.wasm'), wasmPayload);
  fs.writeFileSync(path.join(distDir, 'assets', 'ui', 'sprite.png'), pngPayload);

  const srv = createPokeGridServer({
    distDir,
    storePath: path.join(tmpDir, 'store.json'),
    backupDir: path.join(tmpDir, 'backups'),
    db,
    config: eventConfig,
    world: {
      width: 20,
      height: 20,
      playerStart: [10, 10],
      grid: new Array(400).fill(0),
      collision: new Array(400).fill(0),
    },
  });

  try {
    await new Promise<void>((resolve) => srv.server.listen(0, '127.0.0.1', resolve));
    const addr = srv.server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    // 1. Brotli + immutable cache for hashed JS
    const jsBr = await rawGet(port, '/assets/index-AbCd1234.js', { 'Accept-Encoding': 'gzip, br' });
    assert.equal(jsBr.status, 200);
    assert.equal(jsBr.headers['content-encoding'], 'br');
    assert.match(String(jsBr.headers.vary), /accept-encoding/i);
    assert.equal(jsBr.headers['cache-control'], 'public, max-age=31536000, immutable');
    assert.equal(jsBr.headers['x-content-type-options'], 'nosniff');
    assert.equal(zlib.brotliDecompressSync(jsBr.body).toString('utf8'), jsPayload);
    assert.ok(jsBr.body.length < Buffer.byteLength(jsPayload), 'brotli should shrink JS payload');

    // 2. Gzip + long cache (>= 7 days) for WASM
    const wasmGz = await rawGet(port, '/wasm/firered.wasm', { 'Accept-Encoding': 'gzip' });
    assert.equal(wasmGz.status, 200);
    assert.equal(wasmGz.headers['content-encoding'], 'gzip');
    assert.match(String(wasmGz.headers.vary), /accept-encoding/i);
    const wasmMaxAge = Number(String(wasmGz.headers['cache-control']).match(/max-age=(\d+)/)?.[1] ?? 0);
    assert.ok(wasmMaxAge >= 604800, `expected WASM max-age >= 604800, got ${wasmGz.headers['cache-control']}`);
    assert.deepEqual(zlib.gunzipSync(wasmGz.body), wasmPayload);

    // 3. ETag + 304 Not Modified
    const etag = wasmGz.headers.etag;
    assert.ok(etag, 'expected ETag header');
    const notMod = await rawGet(port, '/wasm/firered.wasm', { 'If-None-Match': etag });
    assert.equal(notMod.status, 304);
    assert.equal(notMod.body.length, 0);

    // 4. HEAD returns empty body with headers
    const headRes = await rawGet(port, '/wasm/firered.wasm', { 'Accept-Encoding': 'gzip' }, 'HEAD');
    assert.equal(headRes.status, 200);
    assert.equal(headRes.body.length, 0);

    // 5. Sprites get long cache and are NOT double-compressed
    const pngRes = await rawGet(port, '/assets/ui/sprite.png', { 'Accept-Encoding': 'br, gzip' });
    assert.equal(pngRes.status, 200);
    assert.equal(pngRes.headers['content-encoding'], undefined);
    const pngMaxAge = Number(String(pngRes.headers['cache-control']).match(/max-age=(\d+)/)?.[1] ?? 0);
    assert.ok(pngMaxAge >= 604800, `expected sprite max-age >= 604800, got ${pngRes.headers['cache-control']}`);
    assert.deepEqual(pngRes.body, pngPayload);

    // 6. HTML & sw.js remain no-cache
    const htmlRes = await rawGet(port, '/index.html');
    assert.equal(htmlRes.headers['cache-control'], 'no-cache');
    const swRes = await rawGet(port, '/sw.js');
    assert.equal(swRes.headers['cache-control'], 'no-cache');

    // 7. /world.json stays no-store and supports gzip compression
    const worldRes = await rawGet(port, '/world.json', { 'Accept-Encoding': 'gzip' });
    assert.equal(worldRes.status, 200);
    assert.equal(worldRes.headers['cache-control'], 'no-store');
    assert.equal(worldRes.headers['content-encoding'], 'gzip');
    assert.equal(JSON.parse(zlib.gunzipSync(worldRes.body).toString('utf8')).width, 20);
  } finally {
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Step 12 Caddy config, README docs, loadtest script, and Playwright E2E spec exist', () => {
  const caddy = fs.readFileSync(path.join(ROOT, 'deploy/Caddyfile.example'), 'utf8');
  assert.match(caddy, /reverse_proxy/);
  assert.match(caddy, /\/ws/);
  assert.match(caddy, /flush_interval\s+-1/);

  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  assert.match(readme, /\.\/init\.sh/);
  assert.match(readme, /npm start/);
  assert.match(readme, /backup/i);
  assert.match(readme, /restore/i);
  assert.match(readme, /Caddy/i);
  assert.match(readme, /loadtest/i);
  assert.match(readme, /pokefirered/i);
  assert.match(readme, /playwright/i);

  const loadtestPath = path.join(ROOT, 'scripts/loadtest.ts');
  assert.ok(fs.existsSync(loadtestPath), 'scripts/loadtest.ts must exist');
  const loadtestSrc = fs.readFileSync(loadtestPath, 'utf8');
  assert.match(loadtestSrc, /150/);
  assert.match(loadtestSrc, /p95/i);
  assert.match(loadtestSrc, /500/);

  const pwConfig = path.join(ROOT, 'playwright.config.ts');
  const e2eSpec = path.join(ROOT, 'e2e/twoPlayerLeague.spec.ts');
  assert.ok(fs.existsSync(pwConfig), 'playwright.config.ts must exist');
  assert.ok(fs.existsSync(e2eSpec), 'e2e/twoPlayerLeague.spec.ts must exist');
  const e2eSrc = fs.readFileSync(e2eSpec, 'utf8');
  assert.match(e2eSrc, /newContext/);
  assert.match(e2eSrc, /league/i);
  assert.match(e2eSrc, /gym/i);
  assert.match(e2eSrc, /tutorial/i);

  const gitignore = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
  assert.match(gitignore, /pokefirered/);
  assert.match(gitignore, /firered\.wasm|client\/public\/wasm/);
});
