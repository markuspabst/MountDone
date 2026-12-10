import { createHash, randomBytes } from 'node:crypto';
import type { UserRepository } from '../infra/userRepository.ts';
import { hashPassword, verifyPassword } from '../infra/passwords.ts';
import type { ApiToken, Credentials, CreatedApiToken } from '@mountdone/shared';

const TOKEN_BYTES = 32;
/** Distinguishes agent API tokens from browser session tokens. */
const API_TOKEN_PREFIX = 'mdt_';
const SESSION_LIFETIME_MS = 90 * 24 * 3_600_000;

/** Hash used to equalize login timing when the username does not exist. */
const DUMMY_HASH_PROMISE = hashPassword('dummy-password-for-timing');

export interface Session {
  token: string;
  username: string;
}

export const CredentialKind = { Session: 'session', ApiToken: 'apiToken' } as const;
export type CredentialKind = (typeof CredentialKind)[keyof typeof CredentialKind];

export interface AuthenticatedUser {
  id: number;
  username: string;
  kind: CredentialKind;
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export class AuthService {
  private readonly users: UserRepository;

  constructor(users: UserRepository) {
    this.users = users;
  }

  /** Returns null if the username is taken. */
  async register(credentials: Credentials, now: Date): Promise<Session | null> {
    const hash = await hashPassword(credentials.password);
    const user = this.users.create(credentials.username, hash, now);
    if (user === null) {
      return null;
    }
    return this.openSession(user, now);
  }

  /** Returns null on unknown user or wrong password. */
  async login(credentials: Credentials, now: Date): Promise<Session | null> {
    const user = this.users.findByUsername(credentials.username);
    if (user === null) {
      await verifyPassword(credentials.password, await DUMMY_HASH_PROMISE);
      return null;
    }
    if (!(await verifyPassword(credentials.password, user.passwordHash))) {
      return null;
    }
    return this.openSession(user, now);
  }

  authenticate(token: string, now: Date): AuthenticatedUser | null {
    if (token.startsWith(API_TOKEN_PREFIX)) {
      const user = this.users.useApiToken(hashToken(token), now);
      return user === null ? null : { ...user, kind: CredentialKind.ApiToken };
    }
    const user = this.users.findSessionUser(hashToken(token), now);
    return user === null ? null : { ...user, kind: CredentialKind.Session };
  }

  createApiToken(userId: number, name: string, now: Date): CreatedApiToken {
    const token = API_TOKEN_PREFIX + randomBytes(TOKEN_BYTES).toString('base64url');
    return { ...this.users.createApiToken(userId, name, hashToken(token), now), token };
  }

  listApiTokens(userId: number): ApiToken[] {
    return this.users.listApiTokens(userId);
  }

  revokeApiToken(userId: number, id: number): boolean {
    return this.users.deleteApiToken(userId, id);
  }

  logout(token: string): void {
    this.users.deleteSession(hashToken(token));
  }

  private openSession(user: { id: number; username: string }, now: Date): Session {
    this.users.deleteExpiredSessions(now);
    const token = randomBytes(TOKEN_BYTES).toString('base64url');
    this.users.createSession(
      hashToken(token),
      user.id,
      now,
      new Date(now.getTime() + SESSION_LIFETIME_MS),
    );
    return { token, username: user.username };
  }
}
