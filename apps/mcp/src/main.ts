import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { WeekStart } from '@mountdone/shared';
import { RemoteStore } from './remoteStore.ts';
import { registerTools } from './tools.ts';

/**
 * MountDone MCP server (stdio). Reads and writes goals and tasks through the sync server.
 * stdout carries the MCP protocol; diagnostics go to stderr.
 */

const SERVER_NAME = 'mountdone';
const SERVER_VERSION = '1.0.0';

function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') {
    console.error(`${name} is not set. See README → "Claude (MCP)".`);
    process.exit(1);
  }
  return value;
}

function parseWeekStart(value: string | undefined): WeekStart {
  if (value === undefined || value === '' || value === 'monday') {
    return WeekStart.Monday;
  }
  if (value === 'sunday') {
    return WeekStart.Sunday;
  }
  console.error(`MOUNTDONE_WEEK_START must be "monday" or "sunday", got "${value}"`);
  process.exit(1);
}

const store = new RemoteStore(requireEnv('MOUNTDONE_URL'), requireEnv('MOUNTDONE_TOKEN'));
const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });
registerTools(server, {
  store,
  weekStart: parseWeekStart(process.env.MOUNTDONE_WEEK_START),
  now: () => new Date(),
});

await server.connect(new StdioServerTransport());
console.error(`MountDone MCP server connected to ${process.env.MOUNTDONE_URL}`);
