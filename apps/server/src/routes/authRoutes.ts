import type { FastifyInstance } from 'fastify';
import { CredentialsSchema } from '@mountdone/shared';
import type { AuthService } from '../domain/authService.ts';
import { bearerToken, HttpStatus } from './http.ts';

const AUTH_RATE_LIMIT = { max: 10, timeWindow: '1 minute' };

export function registerAuthRoutes(
  app: FastifyInstance,
  auth: AuthService,
  options: { allowRegistration: boolean },
): void {
  const rateLimit = { config: { rateLimit: AUTH_RATE_LIMIT } };

  /** Lets the login page decide whether to offer account creation. */
  app.get('/api/auth/config', async () => ({ allowRegistration: options.allowRegistration }));

  app.post('/api/auth/register', rateLimit, async (request, reply) => {
    if (!options.allowRegistration) {
      return reply
        .code(HttpStatus.Forbidden)
        .send({ error: 'Registration is disabled on this server' });
    }
    const parsed = CredentialsSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .code(HttpStatus.BadRequest)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid input' });
    }
    const session = await auth.register(parsed.data, new Date());
    if (session === null) {
      return reply.code(HttpStatus.Conflict).send({ error: 'Username is already taken' });
    }
    request.log.info({ username: session.username }, 'user registered');
    return reply.code(HttpStatus.Created).send(session);
  });

  app.post('/api/auth/login', rateLimit, async (request, reply) => {
    const parsed = CredentialsSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(HttpStatus.Unauthorized).send({ error: 'Invalid username or password' });
    }
    const session = await auth.login(parsed.data, new Date());
    if (session === null) {
      request.log.warn({ username: parsed.data.username }, 'login failed');
      return reply.code(HttpStatus.Unauthorized).send({ error: 'Invalid username or password' });
    }
    return session;
  });

  app.post('/api/auth/logout', async (request, reply) => {
    const token = bearerToken(request);
    if (token !== null) {
      auth.logout(token);
    }
    return reply.code(HttpStatus.NoContent).send();
  });
}
