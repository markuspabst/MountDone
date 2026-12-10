import type { DatabaseSync } from 'node:sqlite';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import type { Config } from './config.ts';
import { AuthService } from './domain/authService.ts';
import { SyncService } from './domain/syncService.ts';
import { RecordRepository } from './infra/recordRepository.ts';
import { UserRepository } from './infra/userRepository.ts';
import { registerAuthRoutes } from './routes/authRoutes.ts';
import { HttpStatus } from './routes/http.ts';
import { registerSyncRoutes } from './routes/syncRoutes.ts';
import { registerTokenRoutes } from './routes/tokenRoutes.ts';

/** Large enough for a full sync batch of maximum-size records. */
const BODY_LIMIT_BYTES = 16 * 1024 * 1024;

export async function buildApp(
  config: Config,
  db: DatabaseSync,
  options: { logger: boolean },
): Promise<FastifyInstance> {
  const app = Fastify({
    logger: options.logger && { redact: ['req.headers.authorization', 'req.headers.cookie'] },
    bodyLimit: BODY_LIMIT_BYTES,
    trustProxy: config.trustProxy,
  });

  if (config.corsOrigins.length > 0) {
    await app.register(cors, { origin: config.corsOrigins });
  }
  await app.register(rateLimit, { global: false });

  const auth = new AuthService(new UserRepository(db));
  const sync = new SyncService(db, new RecordRepository(db));

  app.get('/api/health', async () => ({ ok: true }));
  registerAuthRoutes(app, auth, { allowRegistration: config.allowRegistration });
  registerSyncRoutes(app, auth, sync);
  registerTokenRoutes(app, auth);

  if (config.staticDir !== null) {
    await app.register(fastifyStatic, { root: config.staticDir });
    // Single-page app: unknown non-API GETs get index.html so client-side routes work on reload.
    app.setNotFoundHandler((request, reply) => {
      if (request.method === 'GET' && !request.url.startsWith('/api/')) {
        return reply.sendFile('index.html');
      }
      return reply.code(HttpStatus.NotFound).send({ error: 'Not found' });
    });
  }

  return app;
}
