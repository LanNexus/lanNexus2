import { sqliteTable, text, integer, uniqueIndex, index } from 'drizzle-orm/sqlite-core';

export const agents = sqliteTable('agents', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  os: text('os').notNull(),
  hostname: text('hostname'),
  ip: text('ip').notNull(),
  // Port the agent's HTTP API listens on. Falls back to AGENT_API_PORT.
  apiPort: integer('api_port'),
  // Bearer token agents present to the register endpoint, agent auth
  // middleware, and the agent WebSocket. Never serialized by AgentResource.
  token: text('token'),
  status: text('status').notNull().default('offline'),
  version: text('version'),
  lastSeen: integer('last_seen', { mode: 'timestamp' }),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().$onUpdateFn(() => new Date()),
}, (table) => ({
  nameUnique: uniqueIndex('agents_name_unique').on(table.name),
  tokenUnique: uniqueIndex('agents_token_unique').on(table.token),
}));

export const agentLogs = sqliteTable('agent_logs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  agentId: integer('agent_id').notNull().references(() => agents.id, { onDelete: 'cascade' }),
  timestamp: integer('timestamp', { mode: 'timestamp' }).notNull().$defaultFn(() => new Date()),
  level: text('level').notNull().default('info'),
  message: text('message').notNull(),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().$defaultFn(() => new Date()),
}, (table) => ({
  agentTimeIdx: index('agent_logs_agent_id_timestamp_idx').on(table.agentId, table.timestamp),
}));

export type Agent = typeof agents.$inferSelect;
export type NewAgent = typeof agents.$inferInsert;
export type AgentLog = typeof agentLogs.$inferSelect;
export type NewAgentLog = typeof agentLogs.$inferInsert;
