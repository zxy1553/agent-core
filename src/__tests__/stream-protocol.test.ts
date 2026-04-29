/**
 * Stream Protocol tests
 */
import {
  serializeCoreEvent,
  createSystemEvent,
  createResultEvent,
  toJsonLine,
  parseInputLine,
  extractTextFromInput,
} from '../streamProtocol';
import type { CoreEventEnvelope } from '../events';

function makeEnvelope(event: Record<string, unknown>): CoreEventEnvelope {
  return {
    seq: 0,
    timestamp: Date.now(),
    correlationId: '',
    event: event as CoreEventEnvelope['event'],
  };
}

describe('serializeCoreEvent', () => {
  it('translates content_delta to assistant event', () => {
    const events = serializeCoreEvent(makeEnvelope({
      type: 'content_delta',
      text: 'Hello world',
    }));
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('assistant');
    const msg = (events[0] as { message: { content: Array<{ type: string; text: string }> } }).message;
    expect(msg.content[0].type).toBe('text');
    expect(msg.content[0].text).toBe('Hello world');
  });

  it('translates tool_call_start to assistant tool_use event', () => {
    const events = serializeCoreEvent(makeEnvelope({
      type: 'tool_call_start',
      toolName: 'bash',
      args: { command: 'ls' },
      callId: 'call_123',
    }));
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('assistant');
    const msg = (events[0] as { message: { content: Array<{ type: string; name: string; id: string }> } }).message;
    expect(msg.content[0].type).toBe('tool_use');
    expect(msg.content[0].name).toBe('bash');
    expect(msg.content[0].id).toBe('call_123');
  });

  it('translates tool_call_done to assistant tool_result event', () => {
    const events = serializeCoreEvent(makeEnvelope({
      type: 'tool_call_done',
      toolName: 'bash',
      result: 'file1.txt\nfile2.txt',
      duration: 100,
    }));
    expect(events).toHaveLength(1);
    const msg = (events[0] as { message: { content: Array<{ type: string; content: string }> } }).message;
    expect(msg.content[0].type).toBe('tool_result');
    expect(msg.content[0].content).toBe('file1.txt\nfile2.txt');
  });

  it('tool_result.tool_use_id matches tool_use.id when callId is present', () => {
    const callId = 'call_abc123';
    const startEvents = serializeCoreEvent(makeEnvelope({
      type: 'tool_call_start',
      toolName: 'bash',
      args: { command: 'ls' },
      callId,
    }));
    const doneEvents = serializeCoreEvent(makeEnvelope({
      type: 'tool_call_done',
      toolName: 'bash',
      callId,
      result: 'output',
      duration: 50,
    }));
    const toolUseId = (startEvents[0] as { message: { content: Array<{ id: string }> } }).message.content[0].id;
    const toolResultId = (doneEvents[0] as { message: { content: Array<{ tool_use_id: string }> } }).message.content[0].tool_use_id;
    expect(toolUseId).toBe(callId);
    expect(toolResultId).toBe(callId);
    expect(toolResultId).toBe(toolUseId);
  });

  it('tool_result.tool_use_id falls back to toolName when callId is absent', () => {
    const events = serializeCoreEvent(makeEnvelope({
      type: 'tool_call_done',
      toolName: 'bash',
      result: 'output',
      duration: 50,
    }));
    const toolResultId = (events[0] as { message: { content: Array<{ tool_use_id: string }> } }).message.content[0].tool_use_id;
    expect(toolResultId).toBe('bash');
  });

  it('translates thinking_delta to debug log', () => {
    const events = serializeCoreEvent(makeEnvelope({
      type: 'thinking_delta',
      text: 'reasoning about the problem...',
    }));
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('log');
    expect((events[0] as { level: string }).level).toBe('debug');
  });

  it('translates status to info log', () => {
    const events = serializeCoreEvent(makeEnvelope({
      type: 'status',
      message: 'Processing...',
    }));
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('log');
    expect((events[0] as { level: string; message: string }).level).toBe('info');
    expect((events[0] as { message: string }).message).toBe('Processing...');
  });

  it('translates error to error log', () => {
    const events = serializeCoreEvent(makeEnvelope({
      type: 'error',
      message: 'Something went wrong',
    }));
    expect(events).toHaveLength(1);
    expect((events[0] as { level: string }).level).toBe('error');
  });

  it('returns empty array for suppressed events', () => {
    expect(serializeCoreEvent(makeEnvelope({ type: 'content_done' }))).toHaveLength(0);
    expect(serializeCoreEvent(makeEnvelope({ type: 'plan_update', steps: [] }))).toHaveLength(0);
    expect(serializeCoreEvent(makeEnvelope({ type: 'turn_diff', changedFiles: [] }))).toHaveLength(0);
  });

  it('translates run_error to error log', () => {
    const events = serializeCoreEvent(makeEnvelope({
      type: 'run_error',
      error: new Error('timeout'),
      partial: false,
    }));
    expect(events).toHaveLength(1);
    expect((events[0] as { level: string }).level).toBe('error');
    expect((events[0] as { message: string }).message).toBe('timeout');
  });

  it('translates compaction events to info logs', () => {
    expect(serializeCoreEvent(makeEnvelope({ type: 'compaction_start' }))[0].type).toBe('log');
    const done = serializeCoreEvent(makeEnvelope({
      type: 'compaction_done',
      freedTokens: 5000,
      method: 'summarize',
    }));
    expect(done[0].type).toBe('log');
    expect((done[0] as { message: string }).message).toContain('5000');
  });
});

describe('createSystemEvent', () => {
  it('creates system init event with all fields', () => {
    const event = createSystemEvent({
      sessionId: 'sess_1',
      model: 'gpt-4',
      tools: ['bash', 'read'],
      cwd: '/home/user/project',
    });
    expect(event.type).toBe('system');
    expect(event.subtype).toBe('init');
    expect(event.session_id).toBe('sess_1');
    expect(event.model).toBe('gpt-4');
    expect(event.tools).toEqual(['bash', 'read']);
    expect(event.cwd).toBe('/home/user/project');
  });
});

describe('createResultEvent', () => {
  it('creates success result event', () => {
    const event = createResultEvent({
      subtype: 'success',
      sessionId: 'sess_1',
      durationMs: 5000,
      numTurns: 3,
      inputTokens: 1000,
      outputTokens: 500,
      result: 'Done!',
    });
    expect(event.type).toBe('result');
    expect(event.subtype).toBe('success');
    expect(event.duration_ms).toBe(5000);
    expect(event.num_turns).toBe(3);
    expect(event.result).toBe('Done!');
  });

  it('creates error result event', () => {
    const event = createResultEvent({
      subtype: 'error',
      sessionId: 'sess_1',
      durationMs: 1000,
      numTurns: 1,
      error: 'API timeout',
    });
    expect(event.subtype).toBe('error');
    expect(event.error).toBe('API timeout');
  });
});

describe('toJsonLine', () => {
  it('serializes to JSON string', () => {
    const event = createSystemEvent({
      sessionId: 's1',
      model: 'test',
      tools: [],
      cwd: '/',
    });
    const line = toJsonLine(event);
    expect(JSON.parse(line)).toEqual(event);
  });
});

describe('parseInputLine', () => {
  it('parses valid user input', () => {
    const line = JSON.stringify({
      type: 'user',
      message: {
        role: 'user',
        content: [{ type: 'text', text: 'hello' }],
      },
    });
    const result = parseInputLine(line);
    expect(result).not.toBeNull();
    expect(result!.type).toBe('user');
    expect(result!.message.content[0]).toEqual({ type: 'text', text: 'hello' });
  });

  it('returns null for invalid JSON', () => {
    expect(parseInputLine('not json')).toBeNull();
  });

  it('returns null for non-user type', () => {
    expect(parseInputLine(JSON.stringify({ type: 'system' }))).toBeNull();
  });

  it('returns null for missing message', () => {
    expect(parseInputLine(JSON.stringify({ type: 'user' }))).toBeNull();
  });
});

describe('extractTextFromInput', () => {
  it('extracts text from single text part', () => {
    const input = {
      type: 'user' as const,
      message: {
        role: 'user' as const,
        content: [{ type: 'text' as const, text: 'hello world' }],
      },
    };
    expect(extractTextFromInput(input)).toBe('hello world');
  });

  it('joins multiple text parts', () => {
    const input = {
      type: 'user' as const,
      message: {
        role: 'user' as const,
        content: [
          { type: 'text' as const, text: 'part 1' },
          { type: 'text' as const, text: 'part 2' },
        ],
      },
    };
    expect(extractTextFromInput(input)).toBe('part 1\npart 2');
  });

  it('ignores non-text parts', () => {
    const input = {
      type: 'user' as const,
      message: {
        role: 'user' as const,
        content: [
          { type: 'text' as const, text: 'describe this' },
          { type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/png', data: 'abc' } },
        ],
      },
    };
    expect(extractTextFromInput(input)).toBe('describe this');
  });
});
