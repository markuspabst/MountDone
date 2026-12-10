import { defineConfig } from '@playwright/test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 8788;
const DATABASE_PATH = join(tmpdir(), `mountdone-e2e-${Date.now()}.db`);

/** Runs against the production build served by the real sync server. Requires `npm run build` first. */
export default defineConfig({
  testDir: 'e2e',
  fullyParallel: false,
  use: { baseURL: `http://localhost:${PORT}` },
  webServer: {
    command: 'node ../server/src/main.ts',
    url: `http://localhost:${PORT}/api/health`,
    env: { PORT: String(PORT), DATABASE_PATH, STATIC_DIR: 'dist' },
    reuseExistingServer: false,
  },
});
