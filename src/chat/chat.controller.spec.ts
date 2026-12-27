import type { Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { ChatController } from './chat.controller.js';
import type { ChatService } from './chat.service.js';
import type { ConversationsService } from '../conversations/conversations.service.js';

const conversations = { appendMessage: vi.fn() } as unknown as ConversationsService;

function responseHarness(onWrite?: (chunk: string, close: () => void) => void) {
  let closeHandler = () => {};
  let writableEnded = false;
  let destroyed = false;
  let endCount = 0;
  const chunks: string[] = [];
  const response = {
    status: vi.fn().mockReturnThis(),
    setHeader: vi.fn().mockReturnThis(),
    flushHeaders: vi.fn(),
    on: vi.fn((_event: string, handler: () => void) => { closeHandler = handler; }),
    write: vi.fn((chunk: string) => { chunks.push(chunk); onWrite?.(chunk, closeHandler); return true; }),
    end: vi.fn(() => { writableEnded = true; endCount += 1; }),
    get writableEnded() { return writableEnded; },
    get destroyed() { return destroyed; },
  };
  return { response: response as unknown as Response, chunks, close: () => { destroyed = true; closeHandler(); }, endCount: () => endCount };
}

describe('ChatController SSE lifecycle', () => {
  it('persists a code workflow placeholder before streaming and updates it on completion', async () => {
    const appendMessage = vi.fn().mockResolvedValueOnce({ id: '30' }).mockResolvedValueOnce({ id: '31' });
    const updateAssistantMessage = vi.fn().mockResolvedValue({ id: '31' });
    const conversationService = { appendMessage, updateAssistantMessage, projectContext: vi.fn().mockResolvedValue(undefined) } as unknown as ConversationsService;
    const chatService = { openCodeWorkflow: vi.fn(async () => (async function* () { yield { type: 'summary_delta', delta: 'Generated project.' }; yield { type: 'complete' }; })()) } as unknown as ChatService;
    const controller = new ChatController(chatService, conversationService);
    const harness = responseHarness();

    await controller.codeWorkflow({ conversationId: '17', messages: [{ role: 'user', content: 'Build a project' }] } as never, { user: { userId: 9 } } as never, harness.response);

    expect(appendMessage).toHaveBeenNthCalledWith(2, 9, '17', { role: 'assistant', content: 'Project generation is in progress.' });
    expect(updateAssistantMessage).toHaveBeenCalledWith(9, '17', '31', 'Generated project.');
  });

  it('emits activity, generating, token, and done events for a streamed response', async () => {
    const chatService = { openStream: vi.fn(async () => (async function* () { yield 'Hello'; yield ' world'; })()) } as unknown as ChatService;
    const controller = new ChatController(chatService, conversations);
    const harness = responseHarness();

    await controller.complete({} as never, {} as never, harness.response);

    const frames = harness.chunks.filter((chunk) => chunk.startsWith('data: {')).map((chunk) => JSON.parse(chunk.slice(6).trim()) as Record<string, unknown>);
    expect(frames).toEqual([
      { type: 'activity', status: 'understanding' },
      { type: 'status', status: 'generating' },
      { type: 'token', content: 'Hello', delta: 'Hello' },
      { type: 'token', content: ' world', delta: ' world' },
      { type: 'done' },
    ]);
    expect(harness.chunks.at(-1)).toBe('data: [DONE]\n\n');
    expect(harness.endCount()).toBe(1);
  });

  it('reports provider failures through an SSE error event', async () => {
    const chatService = { openStream: vi.fn().mockRejectedValue(new Error('Provider unavailable')) } as unknown as ChatService;
    const controller = new ChatController(chatService, conversations);
    const harness = responseHarness();

    await controller.complete({} as never, {} as never, harness.response);

    const errorFrame = harness.chunks.find((chunk) => chunk.includes('"type":"error"'));
    expect(errorFrame).toBeDefined();
    expect(errorFrame).toContain('"code":"INTERNAL_ERROR"');
    expect(errorFrame).toContain('The service could not complete this request. Please try again.');
    expect(errorFrame).not.toContain('Provider unavailable');
    expect(harness.chunks.some((chunk) => chunk.includes('"type":"done"'))).toBe(false);
  });

  it('keeps every token in a long streamed response in order', async () => {
    const tokenCount = 160;
    const chatService = {
      openStream: vi.fn(async () => (async function* () {
        for (let index = 0; index < tokenCount; index += 1) yield `part-${index} `;
      })()),
    } as unknown as ChatService;
    const controller = new ChatController(chatService, conversations);
    const harness = responseHarness();

    await controller.complete({} as never, {} as never, harness.response);

    const tokens = harness.chunks.filter((chunk) => chunk.includes('"type":"token"')).map((chunk) => JSON.parse(chunk.slice(6).trim()) as { content: string });
    expect(tokens).toHaveLength(tokenCount);
    expect(tokens[0]?.content).toBe('part-0 ');
    expect(tokens.at(-1)?.content).toBe(`part-${tokenCount - 1} `);
  });

  it('keeps consecutive requests independent', async () => {
    const signals: AbortSignal[] = [];
    const chatService = {
      openStream: vi.fn(async (_body: never, signal?: AbortSignal) => {
        if (signal) signals.push(signal);
        const content = `reply-${signals.length}`;
        return (async function* () { yield content; })();
      }),
    } as unknown as ChatService;
    const controller = new ChatController(chatService, conversations);
    const first = responseHarness();
    const second = responseHarness();

    await controller.complete({} as never, {} as never, first.response);
    await controller.complete({} as never, {} as never, second.response);

    expect(signals).toHaveLength(2);
    expect(signals[0]).not.toBe(signals[1]);
    expect(first.chunks.some((chunk) => chunk.includes('reply-1'))).toBe(true);
    expect(second.chunks.some((chunk) => chunk.includes('reply-2'))).toBe(true);
  });

  it('aborts the service stream and omits done when the client disconnects', async () => {
    let serviceSignal: AbortSignal | undefined;
    const chatService = {
      openStream: vi.fn(async (_body: never, signal?: AbortSignal) => {
        serviceSignal = signal;
        return (async function* () { yield 'first'; yield 'second'; })();
      }),
    } as unknown as ChatService;
    const harness = responseHarness((chunk) => {
      if (chunk.includes('"type":"token"')) harness.close();
    });
    const controller = new ChatController(chatService, conversations);

    await controller.complete({} as never, {} as never, harness.response);

    expect(serviceSignal?.aborted).toBe(true);
    expect(harness.chunks.filter((chunk) => chunk.includes('"type":"token"'))).toHaveLength(1);
    expect(harness.chunks.some((chunk) => chunk.includes('"type":"done"'))).toBe(false);
  });
});
