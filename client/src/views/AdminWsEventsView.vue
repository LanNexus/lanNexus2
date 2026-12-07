<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount, computed } from 'vue';
import { useRouter } from 'vue-router';
import { storeToRefs } from 'pinia';
import { useAuthStore } from '../stores/auth';
import { useWebSocket } from '../composables/useWebSocket';
import PageLayout from '../components/PageLayout.vue';

// ── Static event reference (matches server src/ws/events.ts) ───────────

interface EventField {
  name: string;
  type: string;
  description: string;
}

interface EventDefinition {
  type: string;
  category: string;
  description: string;
  payloadFields: EventField[];
}

const eventDefinitions: EventDefinition[] = [
  {
    type: 'game:created',
    category: 'Game CRUD',
    description: 'A new game has been added to the library',
    payloadFields: [
      { name: 'id', type: 'string', description: 'Game UUID' },
      { name: 'name', type: 'string', description: 'Game name' },
      { name: 'type', type: 'string', description: 'Game type (e.g. "Game", "DLC")' },
      { name: 'status', type: 'string', description: 'Publication status (Draft / Published)' },
      { name: 'description', type: 'string | null', description: 'Game description' },
      { name: 'needsKey', type: 'boolean', description: 'Whether a key is required to play' },
      { name: 'executable', type: 'string | null', description: 'Primary executable path' },
      { name: 'createdAt', type: 'Date | string', description: 'Timestamp of creation' },
      { name: 'updatedAt', type: 'Date | string', description: 'Timestamp of last update' },
    ],
  },
  {
    type: 'game:updated',
    category: 'Game CRUD',
    description: 'An existing game has been modified',
    payloadFields: [
      { name: 'id', type: 'string', description: 'Game UUID' },
      { name: 'name', type: 'string', description: 'Updated game name' },
      { name: 'type', type: 'string', description: 'Updated game type' },
      { name: 'status', type: 'string', description: 'Updated status' },
      { name: 'description', type: 'string | null', description: 'Updated description' },
      { name: 'needsKey', type: 'boolean', description: 'Updated key requirement' },
      { name: 'executable', type: 'string | null', description: 'Updated executable path' },
      { name: 'updatedAt', type: 'Date | string', description: 'New timestamp' },
    ],
  },
  {
    type: 'game:deleted',
    category: 'Game CRUD',
    description: 'A game has been permanently removed',
    payloadFields: [
      { name: 'id', type: 'string', description: 'UUID of the deleted game' },
    ],
  },
  {
    type: 'key:added',
    category: 'Keys',
    description: 'An admin has added a new key to a game',
    payloadFields: [
      { name: 'gameId', type: 'string', description: 'UUID of the game' },
      { name: 'key.id', type: 'number', description: 'Key record ID' },
      { name: 'key.key', type: 'string', description: 'The activation key string' },
      { name: 'key.claimedBy', type: 'number | null', description: 'User ID of claimer (null if unclaimed)' },
      { name: 'key.claimedByName', type: 'string | null', description: 'Display name of claimer' },
      { name: 'key.claimedAt', type: 'Date | string | null', description: 'When the key was claimed' },
      { name: 'key.createdAt', type: 'Date | string', description: 'When the key was added' },
    ],
  },
  {
    type: 'key:claimed',
    category: 'Keys',
    description: 'A user has claimed an available key',
    payloadFields: [
      { name: 'gameId', type: 'string', description: 'UUID of the game' },
      { name: 'keyId', type: 'number', description: 'ID of the claimed key record' },
      { name: 'userId', type: 'number', description: 'ID of the user who claimed it' },
    ],
  },
  {
    type: 'key:assigned',
    category: 'Keys',
    description: 'An admin has assigned a key to a specific user',
    payloadFields: [
      { name: 'gameId', type: 'string', description: 'UUID of the game' },
      { name: 'key.id', type: 'number', description: 'Key record ID' },
      { name: 'key.key', type: 'string', description: 'The activation key string' },
      { name: 'key.claimedBy', type: 'number | null', description: 'Assigned user ID' },
      { name: 'key.claimedByName', type: 'string | null', description: 'Assigned user display name' },
      { name: 'key.claimedAt', type: 'Date | string | null', description: 'Assignment timestamp' },
    ],
  },
  {
    type: 'key:unassigned',
    category: 'Keys',
    description: 'A key has been returned to the available pool',
    payloadFields: [
      { name: 'gameId', type: 'string', description: 'UUID of the game' },
      { name: 'keyId', type: 'number', description: 'ID of the unassigned key record' },
    ],
  },
  {
    type: 'key:deleted',
    category: 'Keys',
    description: 'An admin has permanently deleted a key',
    payloadFields: [
      { name: 'gameId', type: 'string', description: 'UUID of the game' },
      { name: 'keyId', type: 'number', description: 'ID of the deleted key record' },
    ],
  },
  {
    type: 'connection:ready',
    category: 'Connection',
    description: 'The authenticated WebSocket connection is ready',
    payloadFields: [
      { name: 'tracking.heartbeatMs', type: 'number', description: 'Recommended interval between game tracking heartbeats' },
      { name: 'tracking.graceMs', type: 'number', description: 'Time without a heartbeat before an active run expires' },
    ],
  },
  {
    type: 'session:started',
    category: 'Play Sessions',
    description: 'A user has started a tracked game session',
    payloadFields: [
      { name: 'gameId', type: 'string', description: 'UUID of the game' },
      { name: 'session.id', type: 'number', description: 'Play session ID' },
      { name: 'session.gameId', type: 'string', description: 'UUID of the game' },
      { name: 'session.gameName', type: 'string', description: 'Game name' },
      { name: 'session.userId', type: 'number', description: 'ID of the player' },
      { name: 'session.userName', type: 'string', description: 'Player display name' },
      { name: 'session.userEmail', type: 'string | null', description: 'Player email' },
      { name: 'session.startedAt', type: 'Date | string', description: 'Session start time' },
      { name: 'session.endedAt', type: 'Date | string | null', description: 'Session end time, or null while active' },
      { name: 'session.duration', type: 'number | null', description: 'Session duration in seconds, or null while active' },
    ],
  },
  {
    type: 'session:updated',
    category: 'Play Sessions',
    description: 'A tracked game session has been updated',
    payloadFields: [
      { name: 'gameId', type: 'string', description: 'UUID of the game' },
      { name: 'session', type: 'SerializedPlaySession', description: 'Updated serialized play session; fields match session:started' },
    ],
  },
  {
    type: 'session:ended',
    category: 'Play Sessions',
    description: 'A tracked game session has ended',
    payloadFields: [
      { name: 'gameId', type: 'string', description: 'UUID of the game' },
      { name: 'sessionId', type: 'number', description: 'ID of the ended play session' },
      { name: 'userId', type: 'number', description: 'ID of the player' },
    ],
  },
  {
    type: 'activity:created',
    category: 'Activities',
    description: 'A new activity has been created',
    payloadFields: [
      { name: 'id', type: 'string', description: 'Activity ID' },
      { name: 'title', type: 'string', description: 'Activity title' },
      { name: 'description', type: 'string | null', description: 'Activity description' },
      { name: 'startTime', type: 'Date | string', description: 'Activity start time' },
      { name: 'endTime', type: 'Date | string', description: 'Activity end time' },
      { name: 'gameId', type: 'string | null', description: 'Associated game UUID' },
      { name: 'eventId', type: 'string | null', description: 'Associated event ID' },
      { name: 'gameName', type: 'string | null', description: 'Associated game name' },
      { name: 'gameIcon', type: 'string | null', description: 'Associated game icon URL' },
      { name: 'gameHeroImage', type: 'string | null', description: 'Associated game hero image URL' },
      { name: 'createdAt', type: 'Date | string', description: 'Creation timestamp' },
      { name: 'updatedAt', type: 'Date | string', description: 'Last update timestamp' },
    ],
  },
  {
    type: 'activity:updated',
    category: 'Activities',
    description: 'An activity has been updated',
    payloadFields: [
      { name: 'id', type: 'string', description: 'Activity ID' },
      { name: 'title', type: 'string', description: 'Activity title' },
      { name: 'description', type: 'string | null', description: 'Activity description' },
      { name: 'startTime', type: 'Date | string', description: 'Activity start time' },
      { name: 'endTime', type: 'Date | string', description: 'Activity end time' },
      { name: 'gameId', type: 'string | null', description: 'Associated game UUID' },
      { name: 'eventId', type: 'string | null', description: 'Associated event ID' },
      { name: 'gameName', type: 'string | null', description: 'Associated game name' },
      { name: 'gameIcon', type: 'string | null', description: 'Associated game icon URL' },
      { name: 'gameHeroImage', type: 'string | null', description: 'Associated game hero image URL' },
      { name: 'createdAt', type: 'Date | string', description: 'Creation timestamp' },
      { name: 'updatedAt', type: 'Date | string', description: 'Last update timestamp' },
    ],
  },
  {
    type: 'activity:deleted',
    category: 'Activities',
    description: 'An activity has been deleted',
    payloadFields: [
      { name: 'id', type: 'string', description: 'ID of the deleted activity' },
    ],
  },
  {
    type: 'event:created',
    category: 'Events',
    description: 'A new event has been created',
    payloadFields: [
      { name: 'id', type: 'string', description: 'Event ID' },
      { name: 'name', type: 'string', description: 'Event name' },
      { name: 'description', type: 'string | null', description: 'Event description' },
      { name: 'startDate', type: 'string', description: 'Event start date' },
      { name: 'endDate', type: 'string', description: 'Event end date' },
      { name: 'activityCount', type: 'number', description: 'Number of associated activities' },
      { name: 'createdAt', type: 'Date | string', description: 'Creation timestamp' },
      { name: 'updatedAt', type: 'Date | string', description: 'Last update timestamp' },
    ],
  },
  {
    type: 'event:updated',
    category: 'Events',
    description: 'An event has been updated',
    payloadFields: [
      { name: 'id', type: 'string', description: 'Event ID' },
      { name: 'name', type: 'string', description: 'Event name' },
      { name: 'description', type: 'string | null', description: 'Event description' },
      { name: 'startDate', type: 'string', description: 'Event start date' },
      { name: 'endDate', type: 'string', description: 'Event end date' },
      { name: 'activityCount', type: 'number', description: 'Number of associated activities' },
      { name: 'createdAt', type: 'Date | string', description: 'Creation timestamp' },
      { name: 'updatedAt', type: 'Date | string', description: 'Last update timestamp' },
    ],
  },
  {
    type: 'event:deleted',
    category: 'Events',
    description: 'An event has been deleted',
    payloadFields: [
      { name: 'id', type: 'string', description: 'ID of the deleted event' },
    ],
  },
  {
    type: 'server:created',
    category: 'Servers',
    description: 'A server has been created',
    payloadFields: [
      { name: 'id', type: 'number', description: 'Server ID' },
      { name: 'name', type: 'string', description: 'Server name' },
      { name: 'nameAuto', type: 'boolean', description: 'Whether the name is generated automatically' },
      { name: 'gameId', type: 'string', description: 'UUID of the associated game' },
      { name: 'agentId', type: 'number | null', description: 'Assigned agent ID' },
      { name: 'sourceRepoId', type: 'number | null', description: 'Source repository ID, if imported' },
      { name: 'sourceServerId', type: 'string | null', description: 'Source server ID, if imported' },
      { name: 'archive', type: 'string | null', description: 'Server archive URL' },
      { name: 'archiveChecksum', type: 'string | null', description: 'Archive checksum' },
      { name: 'executable', type: 'string | null', description: 'Server executable path' },
      { name: 'gamedigType', type: 'string | null', description: 'GameDig query type' },
      { name: 'queryPort', type: 'number | null', description: 'Query port' },
      { name: 'serverPort', type: 'number | null', description: 'Game server port' },
      { name: 'maxPlayers', type: 'number | null', description: 'Maximum player count' },
      { name: 'serverConfig', type: 'object | null', description: 'Server configuration' },
      { name: 'status', type: 'string', description: 'Current server status' },
      { name: 'installStatus', type: 'string', description: 'Current installation status' },
      { name: 'isInstalled', type: 'boolean', description: 'Whether the server is installed' },
      { name: 'pid', type: 'number | null', description: 'Running process ID' },
      { name: 'currentPlayers', type: 'number | null', description: 'Current player count' },
      { name: 'autoStart', type: 'boolean', description: 'Whether the server starts once after install completes' },
      { name: 'install', type: 'string | null', description: 'Install script' },
      { name: 'uninstall', type: 'string | null', description: 'Uninstall script' },
      { name: 'play', type: 'string | null', description: 'Start script' },
      { name: 'stop', type: 'string | null', description: 'Stop script' },
      { name: 'query', type: 'string | null', description: 'Query script' },
      { name: 'installBlockly', type: 'object | null', description: 'Blockly install script' },
      { name: 'uninstallBlockly', type: 'object | null', description: 'Blockly uninstall script' },
      { name: 'playBlockly', type: 'object | null', description: 'Blockly start script' },
      { name: 'stopBlockly', type: 'object | null', description: 'Blockly stop script' },
      { name: 'queryBlockly', type: 'object | null', description: 'Blockly query script' },
      { name: 'gameName', type: 'string | null', description: 'Associated game name' },
      { name: 'agentName', type: 'string | null', description: 'Assigned agent name' },
      { name: 'agentIp', type: 'string | null', description: 'Assigned agent IP address' },
      { name: 'agentStatus', type: 'string | null', description: 'Assigned agent status' },
      { name: 'createdAt', type: 'Date | string', description: 'Creation timestamp' },
      { name: 'updatedAt', type: 'Date | string', description: 'Last update timestamp' },
    ],
  },
  {
    type: 'server:updated',
    category: 'Servers',
    description: 'A server has been updated',
    payloadFields: [
      { name: 'id', type: 'number', description: 'Server ID' },
      { name: 'name', type: 'string', description: 'Server name' },
      { name: 'nameAuto', type: 'boolean', description: 'Whether the name is generated automatically' },
      { name: 'gameId', type: 'string', description: 'UUID of the associated game' },
      { name: 'agentId', type: 'number | null', description: 'Assigned agent ID' },
      { name: 'sourceRepoId', type: 'number | null', description: 'Source repository ID, if imported' },
      { name: 'sourceServerId', type: 'string | null', description: 'Source server ID, if imported' },
      { name: 'archive', type: 'string | null', description: 'Server archive URL' },
      { name: 'archiveChecksum', type: 'string | null', description: 'Archive checksum' },
      { name: 'executable', type: 'string | null', description: 'Server executable path' },
      { name: 'gamedigType', type: 'string | null', description: 'GameDig query type' },
      { name: 'queryPort', type: 'number | null', description: 'Query port' },
      { name: 'serverPort', type: 'number | null', description: 'Game server port' },
      { name: 'maxPlayers', type: 'number | null', description: 'Maximum player count' },
      { name: 'serverConfig', type: 'object | null', description: 'Server configuration' },
      { name: 'status', type: 'string', description: 'Current server status' },
      { name: 'installStatus', type: 'string', description: 'Current installation status' },
      { name: 'isInstalled', type: 'boolean', description: 'Whether the server is installed' },
      { name: 'pid', type: 'number | null', description: 'Running process ID' },
      { name: 'currentPlayers', type: 'number | null', description: 'Current player count' },
      { name: 'autoStart', type: 'boolean', description: 'Whether the server starts once after install completes' },
      { name: 'install', type: 'string | null', description: 'Install script' },
      { name: 'uninstall', type: 'string | null', description: 'Uninstall script' },
      { name: 'play', type: 'string | null', description: 'Start script' },
      { name: 'stop', type: 'string | null', description: 'Stop script' },
      { name: 'query', type: 'string | null', description: 'Query script' },
      { name: 'installBlockly', type: 'object | null', description: 'Blockly install script' },
      { name: 'uninstallBlockly', type: 'object | null', description: 'Blockly uninstall script' },
      { name: 'playBlockly', type: 'object | null', description: 'Blockly start script' },
      { name: 'stopBlockly', type: 'object | null', description: 'Blockly stop script' },
      { name: 'queryBlockly', type: 'object | null', description: 'Blockly query script' },
      { name: 'gameName', type: 'string | null', description: 'Associated game name' },
      { name: 'agentName', type: 'string | null', description: 'Assigned agent name' },
      { name: 'agentIp', type: 'string | null', description: 'Assigned agent IP address' },
      { name: 'agentStatus', type: 'string | null', description: 'Assigned agent status' },
      { name: 'createdAt', type: 'Date | string', description: 'Creation timestamp' },
      { name: 'updatedAt', type: 'Date | string', description: 'Last update timestamp' },
    ],
  },
  {
    type: 'server:deleted',
    category: 'Servers',
    description: 'A server has been deleted',
    payloadFields: [
      { name: 'id', type: 'number', description: 'ID of the deleted server' },
    ],
  },
  {
    type: 'server:status',
    category: 'Servers',
    description: 'A server status or runtime property has changed',
    payloadFields: [
      { name: 'id', type: 'number', description: 'Server ID' },
      { name: 'status', type: 'string (optional)', description: 'Updated server status' },
      { name: 'installStatus', type: 'string (optional)', description: 'Updated installation status' },
      { name: 'isInstalled', type: 'boolean (optional)', description: 'Updated installation flag' },
      { name: 'autoStart', type: 'boolean (optional)', description: 'Updated start-after-install flag' },
      { name: 'currentPlayers', type: 'number | null (optional)', description: 'Updated player count' },
      { name: 'pid', type: 'number | null (optional)', description: 'Updated process ID' },
      { name: 'agentId', type: 'number | null (optional)', description: 'Updated assigned agent ID' },
    ],
  },
  {
    type: 'server:ready',
    category: 'Servers',
    description: 'A game server is ready for connections',
    payloadFields: [
      { name: 'gameId', type: 'string', description: 'UUID of the game' },
      { name: 'server', type: 'SerializedServer', description: 'Ready server details; fields match server:created' },
      { name: 'ipAddress', type: 'string', description: 'Address clients can use to connect' },
      { name: 'serverPort', type: 'number', description: 'Game server port' },
    ],
  },
  {
    type: 'server:unavailable',
    category: 'Servers',
    description: 'A game server could not be made available',
    payloadFields: [
      { name: 'gameId', type: 'string', description: 'UUID of the game' },
    ],
  },
  {
    type: 'agent:online',
    category: 'Agents',
    description: 'An agent has connected',
    payloadFields: [
      { name: 'id', type: 'number', description: 'Agent ID' },
    ],
  },
  {
    type: 'agent:offline',
    category: 'Agents',
    description: 'An agent has disconnected',
    payloadFields: [
      { name: 'id', type: 'number', description: 'Agent ID' },
    ],
  },
  {
    type: 'agent:updated',
    category: 'Agents',
    description: 'An agent profile or connection detail has changed',
    payloadFields: [
      { name: 'id', type: 'number', description: 'Agent ID' },
      { name: 'name', type: 'string', description: 'Agent name' },
      { name: 'os', type: 'string', description: 'Operating system' },
      { name: 'hostname', type: 'string | null', description: 'Agent hostname' },
      { name: 'ip', type: 'string', description: 'Agent IP address' },
      { name: 'apiPort', type: 'number | null', description: 'Agent API port' },
      { name: 'status', type: 'string', description: 'Agent status' },
      { name: 'version', type: 'string | null', description: 'Agent version' },
      { name: 'lastSeen', type: 'Date | null', description: 'Last heartbeat time' },
      { name: 'createdAt', type: 'Date', description: 'Creation timestamp' },
      { name: 'updatedAt', type: 'Date', description: 'Last update timestamp' },
    ],
  },
  {
    type: 'agent:log',
    category: 'Agents',
    description: 'An agent has sent a log entry',
    payloadFields: [
      { name: 'id', type: 'number', description: 'Agent log ID' },
      { name: 'agentId', type: 'number', description: 'ID of the agent that sent the log' },
      { name: 'timestamp', type: 'Date | string', description: 'Log timestamp' },
      { name: 'level', type: 'string', description: 'Log level (debug, info, warn, or error)' },
      { name: 'message', type: 'string', description: 'Log message' },
      { name: 'createdAt', type: 'Date | string', description: 'Record creation timestamp' },
    ],
  },
  {
    type: 'tracking:ack',
    category: 'Game Tracking',
    description: 'A game tracking request was acknowledged',
    payloadFields: [
      { name: 'runId', type: 'string', description: 'Client-generated UUID for the game run' },
      { name: 'gameId', type: 'string', description: 'UUID of the game' },
      { name: 'operation', type: 'tracking:start | tracking:heartbeat | tracking:stop', description: 'Tracking request that was acknowledged' },
      { name: 'sessionId', type: 'number', description: 'Associated play session ID' },
      { name: 'status', type: 'active | ended', description: 'Current session status' },
    ],
  },
  {
    type: 'tracking:error',
    category: 'Game Tracking',
    description: 'A game tracking request was rejected or failed',
    payloadFields: [
      { name: 'runId', type: 'string (optional)', description: 'Client run UUID, when it could be read from the request' },
      { name: 'code', type: 'string', description: 'Error code (for example VALIDATION_ERROR or INTERNAL_ERROR)' },
      { name: 'message', type: 'string', description: 'Error description' },
    ],
  },
  {
    type: 'sessions:snapshot',
    category: 'Play Sessions',
    description: 'A snapshot of live sessions was returned to a subscribed client',
    payloadFields: [
      { name: 'items', type: 'SerializedPlaySession[]', description: 'Session records; fields match session:started' },
      { name: 'meta.page', type: 'number', description: 'Current page' },
      { name: 'meta.perPage', type: 'number', description: 'Items per page' },
      { name: 'meta.total', type: 'number', description: 'Total matching sessions' },
      { name: 'meta.totalPages', type: 'number', description: 'Total number of pages' },
      { name: 'stats.activeSessions', type: 'number', description: 'Number of active sessions' },
      { name: 'stats.totalSessions', type: 'number', description: 'Total number of sessions' },
      { name: 'stats.uniqueGames', type: 'number', description: 'Number of games played' },
      { name: 'stats.totalHours', type: 'number', description: 'Total play time in hours' },
      { name: 'stats.topGames', type: 'object[]', description: 'Top games by play time; each has gameId, gameName, totalSeconds, sessionCount' },
    ],
  },
  {
    type: 'sessions:error',
    category: 'Play Sessions',
    description: 'A live session snapshot could not be loaded',
    payloadFields: [
      { name: 'message', type: 'string', description: 'Error description' },
    ],
  },
];

// ── Live event log ──────────────────────────────────────────────────────

interface LogEntry {
  id: number;
  timestamp: Date;
  type: string;
  payload: unknown;
}

const logEntries = ref<LogEntry[]>([]);
const logPaused = ref(false);
const filterText = ref('');
const filterCategory = ref('all');
const expandedPayloadId = ref<number | null>(null);

const auth = useAuthStore();
const { user: currentUser } = storeToRefs(auth);
const router = useRouter();
const { on, off } = useWebSocket();

const categories = computed(() => {
  const cats = new Set(eventDefinitions.map((e) => e.category));
  return ['all', ...Array.from(cats)];
});

const filteredDefinitions = computed(() => {
  if (filterCategory.value === 'all') return eventDefinitions;
  return eventDefinitions.filter((e) => e.category === filterCategory.value);
});

const filteredLog = computed(() => {
  if (!filterText.value) return logEntries.value;
  const search = filterText.value.toLowerCase();
  return logEntries.value.filter(
    (entry) =>
      entry.type.toLowerCase().includes(search) ||
      formatPayload(entry.payload).toLowerCase().includes(search),
  );
});

let logCounter = 0;

function handleEvent(type: string, payload: unknown) {
  if (logPaused.value) return;
  logEntries.value.unshift({
    id: ++logCounter,
    timestamp: new Date(),
    type,
    payload,
  });
  // Keep only the last 50 entries
  if (logEntries.value.length > 50) {
    logEntries.value.pop();
  }
}

function handleAnyEvent(payload: unknown, type: string) {
  handleEvent(type, payload);
}

function toggleExpand(id: number) {
  expandedPayloadId.value = expandedPayloadId.value === id ? null : id;
}

function formatTime(date: Date): string {
  return date.toLocaleTimeString();
}

function formatPayload(payload: unknown, space = 0): string {
  return JSON.stringify(payload, null, space) ?? String(payload);
}

function clearLog() {
  logEntries.value = [];
}

onMounted(() => {
  // Redirect non-admins
  if (currentUser.value?.role !== 'admin') {
    router.replace('/');
    return;
  }

  on('*', handleAnyEvent);
});

onBeforeUnmount(() => {
  off('*', handleAnyEvent);
});
</script>

<template>
  <PageLayout>
    <template #title>WebSocket Events</template>
    <template #subtitle>Self-documenting event reference with real-time event log</template>

    <div class="flex flex-col gap-8">
      <!-- Event reference section -->
      <section>
        <div class="flex items-center justify-between pb-4 border-b border-base-300 mb-4">
          <h2 class="text-xl font-bold">Event Reference</h2>
          <div class="flex gap-2">
            <select
              v-model="filterCategory"
              class="select select-sm select-bordered"
            >
              <option v-for="cat in categories" :key="cat" :value="cat">
                {{ cat === 'all' ? 'All Categories' : cat }}
              </option>
            </select>
          </div>
        </div>

        <div class="flex flex-col gap-4">
          <div
            v-for="event in filteredDefinitions"
            :key="event.type"
            class="card bg-base-100 shadow-md"
          >
            <div class="card-body p-4">
              <div class="flex items-start justify-between gap-4">
                <div class="flex flex-col gap-1 min-w-0">
                  <div class="flex items-center gap-2 flex-wrap">
                    <code class="text-sm font-mono font-bold text-primary">{{ event.type }}</code>
                    <span class="badge badge-ghost text-xs">{{ event.category }}</span>
                  </div>
                  <p class="text-sm opacity-70 mt-1">{{ event.description }}</p>
                </div>
              </div>

              <!-- Payload fields -->
              <div class="mt-3">
                <template v-if="event.payloadFields.length > 0">
                  <div class="text-xs font-semibold opacity-50 uppercase tracking-wide mb-2">Payload Fields</div>
                  <div class="overflow-x-auto">
                    <table class="table table-xs table-zebra w-full">
                      <thead>
                        <tr>
                          <th class="w-1/4">Field</th>
                          <th class="w-1/4">Type</th>
                          <th>Description</th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr v-for="field in event.payloadFields" :key="field.name">
                          <td class="font-mono text-xs">{{ field.name }}</td>
                          <td>
                            <span class="badge badge-outline text-xs font-mono">{{ field.type }}</span>
                          </td>
                          <td class="text-sm">{{ field.description }}</td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </template>
                <p v-else class="text-xs opacity-60">Full payload is available in the live event log.</p>
              </div>
            </div>
          </div>
        </div>
      </section>

      <!-- Live event log section -->
      <section>
        <div class="flex items-center justify-between pb-4 border-b border-base-300 mb-4">
          <div class="flex items-center gap-3">
            <h2 class="text-xl font-bold">Live Event Log</h2>
            <span class="badge badge-xs badge-ghost">{{ logEntries.length }} events</span>
          </div>
          <div class="flex items-center gap-2">
            <input
              v-model="filterText"
              type="text"
              placeholder="Filter events..."
              class="input input-sm input-bordered w-40"
            />
            <button
              class="btn btn-sm btn-ghost"
              :class="{ 'btn-active': logPaused }"
              @click="logPaused = !logPaused"
            >
              {{ logPaused ? 'Resume' : 'Pause' }}
            </button>
            <button class="btn btn-sm btn-outline btn-error" @click="clearLog">
              Clear
            </button>
          </div>
        </div>

        <!-- Log entries -->
        <div class="flex flex-col gap-2 max-h-[600px] overflow-y-auto">
          <div
            v-for="entry in filteredLog"
            :key="entry.id"
            class="bg-base-100 rounded-lg border border-base-300 p-3 hover:shadow-sm transition-shadow"
          >
            <div class="flex items-start gap-3">
              <!-- Timestamp -->
              <div class="text-xs opacity-50 font-mono whitespace-nowrap pt-0.5">
                {{ formatTime(entry.timestamp) }}
              </div>
              <!-- Event type badge -->
              <span
                class="badge badge-sm font-mono"
                :class="
                  entry.type.startsWith('game:')
                    ? 'badge-primary'
                    : 'badge-secondary'
                "
              >
                {{ entry.type }}
              </span>
              <!-- Payload preview -->
              <div class="flex-1 min-w-0">
                <p class="text-sm truncate opacity-70 font-mono">
                  {{ formatPayload(entry.payload).slice(0, 120) }}{{ formatPayload(entry.payload).length > 120 ? '...' : '' }}
                </p>
              </div>
              <!-- Expand button -->
              <button
                class="btn btn-xs btn-ghost"
                @click="toggleExpand(entry.id)"
              >
                {{ expandedPayloadId === entry.id ? 'Collapse' : 'Expand' }}
              </button>
            </div>

            <!-- Expanded payload -->
            <div
              v-if="expandedPayloadId === entry.id"
              class="mt-3 pt-3 border-t border-base-300"
            >
              <pre class="text-xs bg-base-200 p-3 rounded-lg overflow-x-auto whitespace-pre-wrap break-all">{{ formatPayload(entry.payload, 2) }}</pre>
            </div>
          </div>

          <!-- Empty state -->
          <div
            v-if="filteredLog.length === 0"
            class="flex flex-col items-center justify-center py-12 opacity-50"
          >
            <p class="text-sm">
              {{ logPaused ? 'Log paused — resume to capture events' : 'No events captured yet. Incoming WebSocket events will appear here as they occur.' }}
            </p>
          </div>
        </div>
      </section>
    </div>
  </PageLayout>
</template>
