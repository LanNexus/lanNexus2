import { Resource } from '../../shared/resources/resource';
import type { Agent, AgentLog } from '../../db/schema';

export class AgentResource extends Resource<Agent> {
  toArray() {
    return {
      id: this.data.id,
      name: this.data.name,
      os: this.data.os,
      hostname: this.data.hostname,
      ip: this.data.ip,
      apiPort: this.data.apiPort,
      status: this.data.status,
      version: this.data.version,
      lastSeen: this.data.lastSeen,
      createdAt: this.data.createdAt,
      updatedAt: this.data.updatedAt,
    };
  }
}

export class AgentLogResource extends Resource<AgentLog> {
  toArray() {
    return {
      id: this.data.id,
      agentId: this.data.agentId,
      timestamp: this.data.timestamp,
      level: this.data.level,
      message: this.data.message,
      createdAt: this.data.createdAt,
    };
  }
}
