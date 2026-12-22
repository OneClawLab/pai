import { afterEach, describe, expect, it, vi } from 'vitest';
import { TtsClient } from '../../src/tts-client.js';
import { ExitCode, PAIError } from '../../src/types.js';

interface SseEvent {
  event: string;
  payload: Record<string, unknown>;
}

function makeSseResponse(events: SseEvent[]): Response {
  const body = `${events.map(({ event, payload }) => `event: ${event}\ndata: ${JSON.stringify(payload)}`).join('\n\n')}\n\n`;
  return new Response(body, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

describe('TtsClient', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('uses TTSSubtitle event 364 word timings without duplicating the 351 sentence', async () => {
    const fetchMock = vi.fn().mockResolvedValue(makeSseResponse([
      { event: '352', payload: { code: 0, data: Buffer.from('audio-data').toString('base64') } },
      { event: '351', payload: { code: 0, sentence: { text: '你好。', words: [] } } },
      {
        event: '364',
        payload: {
          code: 0,
          message: '',
          data: null,
          sentence: {
            text: '你好。',
            words: [
              { word: '你', startTime: 0.1, endTime: 0.2, confidence: 0.91 },
              { word: '好。', startTime: 0.2, endTime: 0.48, confidence: 0.95 },
            ],
          },
        },
      },
      { event: '152', payload: { code: 20000000, message: 'OK' } },
    ]));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await new TtsClient({ apiKey: 'test-key' }).synthesize({
      text: '你好。',
      speaker: 'test-speaker',
    });

    expect(Buffer.from(result.audio).toString()).toBe('audio-data');
    expect(result.sentences).toEqual([
      {
        text: '你好。',
        words: [
          { word: '你', startTime: 0.1, endTime: 0.2, confidence: 0.91 },
          { word: '好。', startTime: 0.2, endTime: 0.48, confidence: 0.95 },
        ],
      },
    ]);

    const requestBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as {
      req_params: { speaker: string; audio_params: { enable_subtitle: boolean } };
    };
    expect(requestBody.req_params.speaker).toBe('test-speaker');
    expect(requestBody.req_params.audio_params.enable_subtitle).toBe(true);
  });

  it('falls back to complete 351 word timings when 364 only covers part of the sentence', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(makeSseResponse([
      {
        event: '351',
        payload: { sentence: { text: '你好。', words: [{ word: '你好。', startTime: 0, endTime: 0.8 }] } },
      },
      {
        event: '364',
        payload: { sentence: { text: '你好。', words: [{ word: '你', startTime: 0, endTime: 0.2 }] } },
      },
      { event: '352', payload: { data: Buffer.from('audio').toString('base64') } },
      { event: '152', payload: { code: 20000000 } },
    ])) as unknown as typeof fetch;

    const result = await new TtsClient({ apiKey: 'test-key' }).synthesize({ text: '你好。', speaker: 'test-speaker' });

    expect(result.sentences).toEqual([
      { text: '你好。', words: [{ word: '你好。', startTime: 0, endTime: 0.8 }] },
    ]);
  });

  it('collects multiple TTSSubtitle events in arrival order', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(makeSseResponse([
      {
        event: '364',
        payload: { sentence: { text: '第一句。', words: [{ word: '第一句。', startTime: 0, endTime: 0.5 }] } },
      },
      {
        event: '364',
        payload: { sentence: { text: '第二句。', words: [{ word: '第二句。', startTime: 0.6, endTime: 1.1 }] } },
      },
      { event: '352', payload: { data: Buffer.from('audio').toString('base64') } },
      { event: '152', payload: { code: 20000000 } },
    ])) as unknown as typeof fetch;

    const result = await new TtsClient({ apiKey: 'test-key' }).synthesize({
      text: '第一句。第二句。',
      speaker: 'test-speaker',
    });

    expect(result.sentences.map(({ text }) => text)).toEqual(['第一句。', '第二句。']);
    expect(result.sentences.flatMap(({ words }) => words.map(({ startTime, endTime }) => [startTime, endTime])))
      .toEqual([[0, 0.5], [0.6, 1.1]]);
  });

  it('keeps 351 sentence parsing as a fallback when no subtitle event arrives', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(makeSseResponse([
      {
        event: '351',
        payload: {
          sentence: {
            text: '兼容字幕。',
            words: [{ word: '兼容', startTime: 0, endTime: 0.3 }],
          },
        },
      },
      { event: '352', payload: { data: Buffer.from('audio').toString('base64') } },
      { event: '152', payload: { code: 20000000 } },
    ])) as unknown as typeof fetch;

    const result = await new TtsClient({ apiKey: 'test-key' }).synthesize({
      text: '兼容字幕。',
      speaker: 'test-speaker',
    });

    expect(result.sentences).toEqual([
      { text: '兼容字幕。', words: [{ word: '兼容', startTime: 0, endTime: 0.3 }] },
    ]);
  });

  it('raises an API error for a failed SSE event', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(makeSseResponse([
      { event: '153', payload: { code: 0, message: 'synthesis failed' } },
    ])) as unknown as typeof fetch;

    await expect(new TtsClient({ apiKey: 'test-key' }).synthesize({
      text: '测试。',
      speaker: 'test-speaker',
    })).rejects.toMatchObject({
      name: 'PAIError',
      exitCode: ExitCode.API_ERROR,
    } satisfies Partial<PAIError>);
  });
});
