import { defineConfig } from '@playwright/test';

const PORT = Number(process.env.E2E_PORT || 5199);

export default defineConfig({
  testDir: './e2e',
  timeout: 120_000,
  expect: {
    timeout: 15_000,
  },
  fullyParallel: false,
  workers: 1,
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    viewport: { width: 360, height: 640 },
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'node server/index.ts',
    url: `http://127.0.0.1:${PORT}/api/health`,
    reuseExistingServer: !process.env.CI,
    env: {
      ...process.env,
      PORT: String(PORT),
      ORGANISER_PASSWORD: process.env.ORGANISER_PASSWORD || 'e2e-organiser-pass',
    },
  },
});
