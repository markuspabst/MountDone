import { resolve } from 'node:path';
import { buildApp } from './app.ts';
import { loadConfig } from './config.ts';
import { openDatabase } from './infra/database.ts';

const config = loadConfig(process.env);
const db = openDatabase(config.databasePath);
const app = await buildApp(
  { ...config, staticDir: config.staticDir === null ? null : resolve(config.staticDir) },
  db,
  { logger: true },
);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    app.log.info({ signal }, 'shutting down');
    void app.close().then(() => db.close());
  });
}

await app.listen({ host: config.host, port: config.port });
