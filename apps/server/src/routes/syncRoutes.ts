import type { FastifyInstance } from 'fastify';
import { SyncRequestSchema } from '@mountdone/shared';
import type { AuthService } from '../domain/authService.ts';
import type { SyncService } from '../domain/syncService.ts';
import { bearerToken, HttpStatus } from './http.ts';

export function registerSyncRoutes(
  app: FastifyInstance,
  auth: AuthService,
  sync: SyncService,
): void {
  app.post('/api/sync', async (request, reply) => {
    const token = bearerToken(request);
    const user = token === null ? null : auth.authenticate(token, new Date());
    if (user === null) {
      return reply.code(HttpStatus.Unauthorized).send({ error: 'Not signed in' });
    }

    const parsed = SyncRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .code(HttpStatus.BadRequest)
        .send({ error: 'Invalid sync payload', issues: parsed.error.issues });
    }

    const response = sync.sync(user.id, parsed.data);
    request.log.info(
      { userId: user.id, pushed: parsed.data.changes.length, pulled: response.changes.length },
      'sync completed',
    );
    return response;
  });
}
