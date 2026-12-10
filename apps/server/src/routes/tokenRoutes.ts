import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { CreateApiTokenRequestSchema } from '@mountdone/shared';
import { CredentialKind } from '../domain/authService.ts';
import type { AuthenticatedUser, AuthService } from '../domain/authService.ts';
import { bearerToken, HttpStatus } from './http.ts';

/** Token management requires a browser session; an API token cannot mint or revoke tokens. */
function sessionUser(
  auth: AuthService,
  request: FastifyRequest,
  reply: FastifyReply,
): AuthenticatedUser | null {
  const token = bearerToken(request);
  const user = token === null ? null : auth.authenticate(token, new Date());
  if (user === null || user.kind !== CredentialKind.Session) {
    void reply
      .code(HttpStatus.Unauthorized)
      .send({ error: 'Sign in from the app to manage tokens' });
    return null;
  }
  return user;
}

export function registerTokenRoutes(app: FastifyInstance, auth: AuthService): void {
  app.get('/api/tokens', async (request, reply) => {
    const user = sessionUser(auth, request, reply);
    if (user === null) {
      return reply;
    }
    return auth.listApiTokens(user.id);
  });

  app.post('/api/tokens', async (request, reply) => {
    const user = sessionUser(auth, request, reply);
    if (user === null) {
      return reply;
    }
    const parsed = CreateApiTokenRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .code(HttpStatus.BadRequest)
        .send({ error: 'Token name must be 1–100 characters' });
    }
    const created = auth.createApiToken(user.id, parsed.data.name, new Date());
    request.log.info({ userId: user.id, tokenId: created.id }, 'api token created');
    return reply.code(HttpStatus.Created).send(created);
  });

  app.delete<{ Params: { id: string } }>('/api/tokens/:id', async (request, reply) => {
    const user = sessionUser(auth, request, reply);
    if (user === null) {
      return reply;
    }
    const id = Number(request.params.id);
    if (!Number.isInteger(id) || !auth.revokeApiToken(user.id, id)) {
      return reply.code(HttpStatus.NotFound).send({ error: 'Token not found' });
    }
    request.log.info({ userId: user.id, tokenId: id }, 'api token revoked');
    return reply.code(HttpStatus.NoContent).send();
  });
}
