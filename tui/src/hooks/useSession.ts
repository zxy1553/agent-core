/**
 * Session hook -- manages session lifecycle, message state, and event dispatch.
 */

import { useState, useCallback, useEffect, useRef } from 'react';
import type {
  CoreEventEnvelope,
  Message,
  ToolCall,
  PendingApproval,
  PlanItem,
  DetailedUsage,
} from '../lib/types.js';
import * as api from '../lib/api.js';
import { useSSE } from './useSSE.js';

export interface SessionState {
  sessionId: string | null;
  connected: boolean;
  sseError: string | null;
  isRunning: boolean;
  messages: Message[];
  currentStreamingText: string;
  currentThinkingText: string;
  toolCalls: ToolCall[];
  pendingApproval: PendingApproval | null;
  plan: PlanItem[];
  usage: { totalTokens: number; totalCost: number; cumulative: DetailedUsage | null };
  model: string;
  error: string | null;
}

export interface SessionActions {
  sendMessage: (text: string) => Promise<void>;
  approve: (requestId: string, approved: boolean) => Promise<void>;
  interrupt: () => Promise<void>;
  newSession: () => Promise<void>;
  addSystemMessage: (text: string) => void;
}

export function useSession(): SessionState & SessionActions {
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [isRunning, setIsRunning] = useState(false);
  const [messages, setMessages] = useState<Message[]>([]);
  const [currentStreamingText, setCurrentStreamingText] = useState('');
  const [currentThinkingText, setCurrentThinkingText] = useState('');
  const [toolCalls, setToolCalls] = useState<ToolCall[]>([]);
  const [pendingApproval, setPendingApproval] = useState<PendingApproval | null>(null);
  const [plan, setPlan] = useState<PlanItem[]>([]);
  const [usage, setUsage] = useState<{ totalTokens: number; totalCost: number; cumulative: DetailedUsage | null }>({
    totalTokens: 0,
    totalCost: 0,
    cumulative: null,
  });
  const [model, setModel] = useState('');
  const [error, setError] = useState<string | null>(null);

  const streamingRef = useRef('');

  const handleEvent = useCallback((envelope: CoreEventEnvelope) => {
    const event = envelope.event;

    switch (event.type) {
      case 'content_delta':
        streamingRef.current += event.text;
        setCurrentStreamingText(streamingRef.current);
        break;

      case 'content_done':
        if (streamingRef.current) {
          setMessages((prev) => [
            ...prev,
            { role: 'assistant', content: streamingRef.current, timestamp: Date.now() },
          ]);
        }
        streamingRef.current = '';
        setCurrentStreamingText('');
        setCurrentThinkingText('');
        break;

      case 'thinking_delta':
        setCurrentThinkingText((prev) => prev + event.text);
        break;

      case 'tool_call_start':
        setToolCalls((prev) => [
          ...prev,
          {
            callId: event.callId,
            toolName: event.toolName,
            args: event.args,
            status: 'running',
            startTime: Date.now(),
          },
        ]);
        break;

      case 'tool_call_done':
        setToolCalls((prev) =>
          prev.map((tc) =>
            tc.toolName === event.toolName && tc.status === 'running'
              ? {
                  ...tc,
                  status: event.errorType ? 'error' as const : 'done' as const,
                  result: event.result,
                  duration: event.duration,
                  errorType: event.errorType,
                }
              : tc,
          ),
        );
        break;

      case 'tool_approval_request':
        setPendingApproval({
          requestId: event.requestId,
          toolName: event.toolName,
          args: event.args,
        });
        break;

      case 'plan_update':
        setPlan(event.steps);
        break;

      case 'usage':
        setUsage({
          totalTokens: event.cumulative.totalTokens,
          totalCost: event.totalCost,
          cumulative: event.cumulative,
        });
        break;

      case 'turn_start':
        setModel(event.model);
        break;

      case 'run_start':
        setIsRunning(true);
        setToolCalls([]);
        setError(null);
        break;

      case 'run_complete':
        setIsRunning(false);
        break;

      case 'run_error':
        setIsRunning(false);
        setError(typeof event.error === 'object' && event.error?.message
          ? event.error.message
          : String(event.error || 'Unknown error'));
        break;

      case 'run_interrupted':
        setIsRunning(false);
        break;

      case 'status':
        // Could display as a system message
        break;

      case 'error':
        setError(event.message);
        break;
    }
  }, []);

  const { connected, error: sseError } = useSSE(sessionId, handleEvent);

  // Create session on mount
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const health = await api.getHealth();
        if (cancelled) return;
        if (health.status === 'ok') {
          const session = await api.createSession();
          if (cancelled) return;
          setSessionId(session.sessionId);
          setModel(session.model);
        }
      } catch (err) {
        if (cancelled) return;
        setError(`Failed to connect: ${err instanceof Error ? err.message : String(err)}`);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const sendMessage = useCallback(async (text: string) => {
    if (!sessionId || isRunning) return;
    setMessages((prev) => [
      ...prev,
      { role: 'user', content: text, timestamp: Date.now() },
    ]);
    streamingRef.current = '';
    setCurrentStreamingText('');
    setCurrentThinkingText('');
    try {
      await api.sendMessage(sessionId, text);
    } catch (err) {
      setError(`Send failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [sessionId, isRunning]);

  const approve = useCallback(async (requestId: string, approved: boolean) => {
    if (!sessionId) return;
    try {
      await api.approveToolCall(sessionId, requestId, approved);
      setPendingApproval(null);
    } catch (err) {
      setError(`Approval failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [sessionId]);

  const interrupt = useCallback(async () => {
    if (!sessionId) return;
    try {
      await api.interruptRun(sessionId);
    } catch (err) {
      setError(`Interrupt failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [sessionId]);

  const newSession = useCallback(async () => {
    try {
      const session = await api.createSession();
      setSessionId(session.sessionId);
      setModel(session.model);
      setMessages([]);
      setToolCalls([]);
      setPlan([]);
      setPendingApproval(null);
      setCurrentStreamingText('');
      setCurrentThinkingText('');
      setIsRunning(false);
      setError(null);
      streamingRef.current = '';
    } catch (err) {
      setError(`New session failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, []);

  const addSystemMessage = useCallback((text: string) => {
    setMessages((prev) => [
      ...prev,
      { role: 'system', content: text, timestamp: Date.now() },
    ]);
  }, []);

  return {
    sessionId,
    connected,
    sseError,
    isRunning,
    messages,
    currentStreamingText,
    currentThinkingText,
    toolCalls,
    pendingApproval,
    plan,
    usage,
    model,
    error,
    sendMessage,
    approve,
    interrupt,
    newSession,
    addSystemMessage,
  };
}
