/**
 * SSE hook -- subscribes to server-sent events from agent-core.
 */

import { useState, useEffect, useRef } from 'react';
import { EventSource as NodeEventSource } from 'eventsource';
import type { CoreEventEnvelope } from '../lib/types.js';
import { getSSEUrl } from '../lib/api.js';

// Node.js does not have global EventSource; use the eventsource package
const EventSourceImpl = NodeEventSource as unknown as typeof EventSource;

export interface UseSSEResult {
  connected: boolean;
  error: string | null;
  lastEvent: CoreEventEnvelope | null;
}

export function useSSE(
  sessionId: string | null,
  onEvent?: (envelope: CoreEventEnvelope) => void,
): UseSSEResult {
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastEvent, setLastEvent] = useState<CoreEventEnvelope | null>(null);
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;

  const lastSeqRef = useRef<number>(-1);

  useEffect(() => {
    if (!sessionId) return;

    let es: EventSource | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let disposed = false;

    function connect() {
      if (disposed) return;

      const url = lastSeqRef.current >= 0
        ? `${getSSEUrl(sessionId!)}?lastEventId=${lastSeqRef.current}`
        : getSSEUrl(sessionId!);

      es = new EventSourceImpl(url);

      es.onopen = () => {
        if (disposed) return;
        setConnected(true);
        setError(null);
      };

      // Our server sends named events (event: content_delta, etc.)
      // onmessage only catches events without an event: field.
      // We need to listen for each known event type.
      const eventTypes = [
        'run_start', 'run_complete', 'run_error',
        'turn_start', 'turn_complete',
        'content_delta', 'content_done',
        'thinking_delta',
        'tool_call_start', 'tool_call_done', 'tool_approval_request',
        'plan_update', 'compaction_start', 'compaction_done',
        'usage', 'turn_diff', 'lint_error',
        'status', 'error',
        'checkpoint_created', 'checkpoint_restored',
        'background_task_spawned', 'background_task_progress',
        'background_task_completed', 'background_task_failed', 'background_task_aborted',
      ];

      const handler = (ev: MessageEvent) => {
        if (disposed) return;
        try {
          const envelope: CoreEventEnvelope = JSON.parse(ev.data);
          lastSeqRef.current = envelope.seq;
          setLastEvent(envelope);
          onEventRef.current?.(envelope);
        } catch {
          // ignore parse errors
        }
      };

      for (const t of eventTypes) {
        es.addEventListener(t, handler as EventListener);
      }
      // Also listen for unnamed events (fallback)
      es.onmessage = handler;

      es.onerror = () => {
        if (disposed) return;
        setConnected(false);
        setError('SSE connection lost, reconnecting...');
        es?.close();
        reconnectTimer = setTimeout(connect, 3000);
      };
    }

    connect();

    return () => {
      disposed = true;
      es?.close();
      if (reconnectTimer) clearTimeout(reconnectTimer);
      setConnected(false);
    };
  }, [sessionId]);

  return { connected, error, lastEvent };
}
