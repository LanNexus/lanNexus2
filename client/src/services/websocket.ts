type EventHandler = (payload: unknown, type: string) => void;

interface WSEventMessage {
  type: string;
  payload: unknown;
}

/**
 * Singleton WebSocket service.
 * Manages a single shared connection, auto-reconnection, and an event bus.
 * Vue components use the `useWebSocket()` composable; Pinia stores can
 * import this directly.
 *
 * Usage outside Vue:
 *   import { wsService } from '@/services/websocket';
 *   wsService.on('game:created', (payload) => { ... });
 */
class WebSocketService {
  private ws: WebSocket | null = null;
  private handlers = new Map<string, Set<EventHandler>>();
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private _connected = false;

  /** Whether the socket is currently open. */
  get connected(): boolean {
    return this._connected;
  }

  send(type: string, payload: unknown): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify({ type, payload }));
    return true;
  }

  /** Connect to the WebSocket server. Safe to call multiple times. */
  connect(): void {
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    this.ws = new WebSocket(this.getUrl());

    this.ws.onopen = () => {
      this._connected = true;
      this.reconnectAttempts = 0;
      this.emitState();
    };

    this.ws.onmessage = (event: MessageEvent) => {
      try {
        const message: WSEventMessage = JSON.parse(event.data);
        if (typeof message.type !== 'string') return;

        const typeHandlers = this.handlers.get(message.type);
        typeHandlers?.forEach((handler) => handler(message.payload, message.type));

        if (message.type !== '*') {
          this.handlers.get('*')?.forEach((handler) => handler(message.payload, message.type));
        }
      } catch {
        // Ignore malformed messages
      }
    };

    this.ws.onclose = () => {
      this._connected = false;
      this.emitState();
      this.scheduleReconnect();
    };

    this.ws.onerror = () => {
      this.ws?.close();
    };
  }

  /** Subscribe to an event type. */
  on(eventType: string, handler: EventHandler): void {
    if (!this.handlers.has(eventType)) {
      this.handlers.set(eventType, new Set());
    }
    this.handlers.get(eventType)!.add(handler);
  }

  /** Unsubscribe from an event type. */
  off(eventType: string, handler: EventHandler): void {
    const typeHandlers = this.handlers.get(eventType);
    if (typeHandlers) {
      typeHandlers.delete(handler);
      if (typeHandlers.size === 0) {
        this.handlers.delete(eventType);
      }
    }
  }

  /** Disconnect and stop reconnecting. */
  disconnect(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.close();
      this.ws = null;
    }
    this._connected = false;
    this.emitState();
  }

  /** Subscribe to connection state changes. Returns an unsubscribe function. */
  onState(listener: (connected: boolean) => void): () => void {
    const handler = () => listener(this._connected);
    this.on('__state__', handler);
    return () => this.off('__state__', handler);
  }

  private getUrl(): string {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${protocol}//${window.location.host}/ws`;
  }

  private emitState(): void {
    this.handlers.get('__state__')?.forEach((handler) => handler(this._connected, '__state__'));
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) return;

    // Exponential backoff: 1s, 2s, 4s, 8s, max 30s
    const delay = Math.min(1000 * 2 ** this.reconnectAttempts, 30000);
    this.reconnectAttempts++;

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }
}

export const wsService = new WebSocketService();
