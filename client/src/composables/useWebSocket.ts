import { ref, onUnmounted } from 'vue';
import { wsService } from '../services/websocket';

/**
 * Thin Vue composable wrapper around the singleton wsService.
 * Handles lifecycle cleanup and reactive connection state.
 *
 * Usage:
 *   const { connected } = useWebSocket();
 *   on('game:created', (game) => { ... });
 */
export function useWebSocket() {
  const connected = ref(wsService.connected);

  // Sync reactive ref with service state
  const unsub = wsService.onState((state) => {
    connected.value = state;
  });

  // Open the shared connection
  wsService.connect();

  function on(eventType: string, handler: (payload: unknown, type: string) => void) {
    wsService.on(eventType, handler);
  }

  function off(eventType: string, handler: (payload: unknown, type: string) => void) {
    wsService.off(eventType, handler);
  }

  onUnmounted(() => {
    unsub();
  });

  return { connected, on, off, disconnect: () => wsService.disconnect() };
}
