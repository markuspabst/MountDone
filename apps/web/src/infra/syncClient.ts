import {
  ApiTokenSchema,
  AuthConfigSchema,
  CreatedApiTokenSchema,
  SessionResponseSchema,
  SyncResponseSchema,
} from '@mountdone/shared';
import type {
  ApiToken,
  AuthConfig,
  CreatedApiToken,
  Credentials,
  SessionResponse,
  SyncRequest,
  SyncResponse,
} from '@mountdone/shared';
import { z } from 'zod';

/** HTTP failure from the sync server. `status` is 0 when the server was unreachable. */
export class SyncHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string, options?: { cause: unknown }) {
    super(message, options);
    this.name = 'SyncHttpError';
    this.status = status;
  }

  /** Network failures and server errors may succeed on retry; client errors will not. */
  get transient(): boolean {
    return this.status === 0 || this.status >= 500;
  }
}

const HTTP_NO_CONTENT = 204;

async function request<S extends z.ZodType>(
  method: 'GET' | 'POST' | 'DELETE',
  serverUrl: string,
  path: string,
  body: unknown,
  schema: S,
  token: string | null,
): Promise<z.infer<S>> {
  const headers: Record<string, string> = {};
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
  }
  if (token !== null) {
    headers.authorization = `Bearer ${token}`;
  }

  let response: Response;
  try {
    response = await fetch(new URL(path, serverUrl), {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (error) {
    throw new SyncHttpError(0, `Cannot reach ${serverUrl}`, { cause: error });
  }

  const payload: unknown =
    response.status === HTTP_NO_CONTENT ? null : await response.json().catch(() => null);
  if (!response.ok) {
    const message =
      (payload as { error?: string } | null)?.error ?? `Server responded ${response.status}`;
    throw new SyncHttpError(response.status, message);
  }
  return schema.parse(payload);
}

export function authConfig(serverUrl: string): Promise<AuthConfig> {
  return request('GET', serverUrl, '/api/auth/config', undefined, AuthConfigSchema, null);
}

export function login(serverUrl: string, credentials: Credentials): Promise<SessionResponse> {
  return request('POST', serverUrl, '/api/auth/login', credentials, SessionResponseSchema, null);
}

export function register(serverUrl: string, credentials: Credentials): Promise<SessionResponse> {
  return request('POST', serverUrl, '/api/auth/register', credentials, SessionResponseSchema, null);
}

export async function logout(serverUrl: string, token: string): Promise<void> {
  await fetch(new URL('/api/auth/logout', serverUrl), {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
  });
}

export function sync(serverUrl: string, token: string, body: SyncRequest): Promise<SyncResponse> {
  return request('POST', serverUrl, '/api/sync', body, SyncResponseSchema, token);
}

export function listApiTokens(serverUrl: string, token: string): Promise<ApiToken[]> {
  return request('GET', serverUrl, '/api/tokens', undefined, z.array(ApiTokenSchema), token);
}

export function createApiToken(
  serverUrl: string,
  token: string,
  name: string,
): Promise<CreatedApiToken> {
  return request('POST', serverUrl, '/api/tokens', { name }, CreatedApiTokenSchema, token);
}

export async function revokeApiToken(serverUrl: string, token: string, id: number): Promise<void> {
  await request('DELETE', serverUrl, `/api/tokens/${id}`, undefined, z.null(), token);
}
