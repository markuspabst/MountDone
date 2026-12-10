export interface Config {
  host: string;
  port: number;
  databasePath: string;
  allowRegistration: boolean;
  /** Trust X-Forwarded-For (client IP for rate limiting). Enable only behind a reverse proxy. */
  trustProxy: boolean;
  /** Origins allowed to call the API cross-origin. Empty: same-origin only. */
  corsOrigins: string[];
  /** Directory with the built web app to serve, or null to serve the API only. */
  staticDir: string | null;
}

const DEFAULT_PORT = 8787;

function parseBoolean(name: string, value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === '') {
    return fallback;
  }
  if (value === 'true') {
    return true;
  }
  if (value === 'false') {
    return false;
  }
  throw new Error(`${name} must be "true" or "false", got "${value}"`);
}

function parsePort(value: string | undefined): number {
  if (value === undefined || value === '') {
    return DEFAULT_PORT;
  }
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`PORT must be an integer between 1 and 65535, got "${value}"`);
  }
  return port;
}

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  return {
    host: env.HOST || '0.0.0.0',
    port: parsePort(env.PORT),
    databasePath: env.DATABASE_PATH || './mountdone.db',
    allowRegistration: parseBoolean('ALLOW_REGISTRATION', env.ALLOW_REGISTRATION, true),
    trustProxy: parseBoolean('TRUST_PROXY', env.TRUST_PROXY, false),
    corsOrigins: (env.CORS_ORIGINS ?? '')
      .split(',')
      .map((o) => o.trim())
      .filter((o) => o !== ''),
    staticDir: env.STATIC_DIR || null,
  };
}
