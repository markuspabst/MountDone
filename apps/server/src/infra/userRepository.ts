import type { DatabaseSync } from 'node:sqlite';
import type { ApiToken } from '@mountdone/shared';

interface ApiTokenRow {
  id: number;
  name: string;
  created_at: string;
  last_used_at: string | null;
}

function toApiToken(row: ApiTokenRow): ApiToken {
  return { id: row.id, name: row.name, createdAt: row.created_at, lastUsedAt: row.last_used_at };
}

export interface UserRow {
  id: number;
  username: string;
  passwordHash: string;
}

export class UserRepository {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  /** Returns null if the username is taken. */
  create(username: string, passwordHash: string, now: Date): UserRow | null {
    const result = this.db
      .prepare(
        'INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING',
      )
      .run(username, passwordHash, now.toISOString());
    if (result.changes === 0) {
      return null;
    }
    return { id: Number(result.lastInsertRowid), username, passwordHash };
  }

  findByUsername(username: string): UserRow | null {
    const row = this.db
      .prepare('SELECT id, username, password_hash FROM users WHERE username = ?')
      .get(username) as { id: number; username: string; password_hash: string } | undefined;
    if (row === undefined) {
      return null;
    }
    return { id: row.id, username: row.username, passwordHash: row.password_hash };
  }

  createSession(tokenHash: string, userId: number, now: Date, expiresAt: Date): void {
    this.db
      .prepare(
        'INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
      )
      .run(tokenHash, userId, now.toISOString(), expiresAt.toISOString());
  }

  findSessionUser(tokenHash: string, now: Date): { id: number; username: string } | null {
    const row = this.db
      .prepare(
        `SELECT users.id AS id, users.username AS username FROM sessions
         JOIN users ON users.id = sessions.user_id
         WHERE sessions.token_hash = ? AND sessions.expires_at > ?`,
      )
      .get(tokenHash, now.toISOString()) as { id: number; username: string } | undefined;
    return row ?? null;
  }

  deleteSession(tokenHash: string): void {
    this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
  }

  deleteExpiredSessions(now: Date): void {
    this.db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now.toISOString());
  }

  createApiToken(userId: number, name: string, tokenHash: string, now: Date): ApiToken {
    const createdAt = now.toISOString();
    const result = this.db
      .prepare('INSERT INTO api_tokens (user_id, name, token_hash, created_at) VALUES (?, ?, ?, ?)')
      .run(userId, name, tokenHash, createdAt);
    return { id: Number(result.lastInsertRowid), name, createdAt, lastUsedAt: null };
  }

  listApiTokens(userId: number): ApiToken[] {
    const rows = this.db
      .prepare(
        'SELECT id, name, created_at, last_used_at FROM api_tokens WHERE user_id = ? ORDER BY id',
      )
      .all(userId) as unknown as ApiTokenRow[];
    return rows.map(toApiToken);
  }

  /** Returns false if the token does not exist or belongs to another user. */
  deleteApiToken(userId: number, id: number): boolean {
    const result = this.db
      .prepare('DELETE FROM api_tokens WHERE id = ? AND user_id = ?')
      .run(id, userId);
    return result.changes > 0;
  }

  /** Finds the owner of an API token and records its use. */
  useApiToken(tokenHash: string, now: Date): { id: number; username: string } | null {
    const row = this.db
      .prepare(
        `UPDATE api_tokens SET last_used_at = ? WHERE token_hash = ?
         RETURNING (SELECT id FROM users WHERE users.id = api_tokens.user_id) AS id,
                   (SELECT username FROM users WHERE users.id = api_tokens.user_id) AS username`,
      )
      .get(now.toISOString(), tokenHash) as { id: number; username: string } | undefined;
    return row ?? null;
  }
}
