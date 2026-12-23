import { afterEach, describe, expect, it, vi } from 'vitest';
import { TtsClient } from '../../src/tts-client.js';
import { ExitCode, PAIError } from '../../src/types.js';

interface JsonlEvent {
  event: string;
  [key: string]: unknown;
}

function makeJsonlResponse(events: JsonlEvent[]): Response {
  const body = `${events.map((event) => JSON.stringify(event)).join('\n')}\n`;
  return new Response(body, {
    status: 200,
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
}

function makeChunkedJsonlResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(body, {
    status: 200,
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
}

const closedFinal = { event: 'final', is_final: true, reason: 'TTS_STREAM_FINAL_REASON_CLOSED' };

describe('TtsClient', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('calls the TTS 3.0 HTTP endpoint and maps alignment events to sentence/word output', async () => {
    const fetchMock = vi.fn().mockResolvedValue(makeJsonlResponse([
      { event: 'ready', session_id: 'session-1' },
      { event: 'audio', audio: Buffer.from('audio-data').toString('base64') },
      {
        event: 'alignment',
        text: '你好。',
        words: [
          { word: '你', startTime: 0.12, endTime: 0.36 },
          { word: '好', startTime: 0.36, endTime: 0.56 },
          { word: '。', startTime: 0.56, endTime: 0.56 },
        ],
        phonemes: [],
      },
      closedFinal,
    ]));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await new TtsClient({ apiKey: 'test-key' }).synthesize({
      text: '你好。',
      speaker: 'multi_female_vv_v3_uranus_bigtts',
    });

    expect(Buffer.from(result.audio).toString()).toBe('audio-data');
    expect(result.sentences).toEqual([{
      text: '你好。',
      words: [
        { word: '你', startTime: 0.12, endTime: 0.36 },
        { word: '好', startTime: 0.36, endTime: 0.56 },
        { word: '。', startTime: 0.56, endTime: 0.56 },
      ],
    }]);
    expect(result.sentences[0]).not.toHaveProperty('phonemes');

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://voice.cn-beijing.volces.com/api/v3/text-to-speech/multi_female_vv_v3_uranus_bigtts/streaming');
    expect(new Headers(init.headers).get('X-Api-Key')).toBe('test-key');
    expect(new Headers(init.headers).get('X-Request-Id')).toMatch(/^[0-9a-f-]{36}$/i);
    expect(JSON.parse(String(init.body))).toEqual({
      text: '你好。',
      model_id: 'doubao-seed-tts-3.0',
      output_format: { format: 'mp3', sample_rate: 24000 },
      enable_subtitle: true,
    });
  });

  it('buffers partial JSONL lines and collects alignment events in arrival order', async () => {
    const frames = [
      { event: 'ready', session_id: 'session-2' },
      { event: 'audio', audio: Buffer.from('audio').toString('base64') },
      { event: 'alignment', text: '第一句。', words: [{ word: '第一句', startTime: 0, endTime: 0.5 }] },
      { event: 'alignment', text: '第二句。', words: [{ word: '第二句', startTime: 0.6, endTime: 1.1 }] },
      closedFinal,
    ].map((event) => JSON.stringify(event)).join('\n') + '\n';
    const splitA = Math.floor(frames.length / 3);
    const splitB = Math.floor(frames.length * 2 / 3);
    globalThis.fetch = vi.fn().mockResolvedValue(makeChunkedJsonlResponse([
      frames.slice(0, splitA), frames.slice(splitA, splitB), frames.slice(splitB),
    ])) as unknown as typeof fetch;

    const result = await new TtsClient({ apiKey: 'test-key' }).synthesize({
      text: '第一句。第二句。',
      speaker: 'multi_female_vv_v3_uranus_bigtts',
    });

    expect(result.sentences.map(({ text }) => text)).toEqual(['第一句。', '第二句。']);
    expect(result.sentences.flatMap(({ words }) => words.map(({ startTime, endTime }) => [startTime, endTime])))
      .toEqual([[0, 0.5], [0.6, 1.1]]);
    expect(Buffer.from(result.audio).toString()).toBe('audio');
  });

  it('uses the configured model/base URL and maps voice options', async () => {
    const fetchMock = vi.fn().mockResolvedValue(makeJsonlResponse([
      { event: 'audio', audio: Buffer.from('audio').toString('base64') },
      closedFinal,
    ]));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await new TtsClient({ apiKey: 'test-key', modelId: 'custom-model', baseUrl: 'https://proxy.example/api/v3' }).synthesize({
      text: 'こんにちは。',
      speaker: 'voice/id',
      speechRate: 50,
      loudnessRate: -50,
      emotion: 'gentle',
      emotionScale: 4,
      contextText: 'Natural delivery.',
    });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://proxy.example/api/v3/text-to-speech/voice%2Fid/streaming');
    expect(JSON.parse(String(init.body))).toEqual({
      text: 'こんにちは。',
      model_id: 'custom-model',
      output_format: { format: 'mp3', sample_rate: 24000 },
      enable_subtitle: true,
      voice_settings: {
        speed: 1.5,
        volume: 0.5,
        instructions: ['gentle', 'Emotion intensity: 4/5', 'Natural delivery.'],
      },
    });
  });

  it('requires ogg_opus to use 48000 Hz', async () => {
    const client = new TtsClient({ apiKey: 'test-key' });
    await expect(client.synthesize({
      text: 'test', speaker: 'multi_female_vv_v3_uranus_bigtts', format: 'ogg_opus', sampleRate: 24000,
    })).rejects.toMatchObject({ exitCode: ExitCode.ARGUMENT_ERROR });
  });

  it('raises an API error for a JSONL error event', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(makeJsonlResponse([
      {
        event: 'error',
        error: {
          type: 'validation_error',
          code: 'unsupported_voice',
          message: 'Voice is unavailable',
          request_id: 'provider-request-1',
        },
      },
    ])) as unknown as typeof fetch;

    await expect(new TtsClient({ apiKey: 'test-key' }).synthesize({
      text: '测试。',
      speaker: 'multi_female_vv_v3_uranus_bigtts',
    })).rejects.toMatchObject({
      name: 'PAIError',
      exitCode: ExitCode.API_ERROR,
      context: { code: 'unsupported_voice', requestId: 'provider-request-1' },
    } satisfies Partial<PAIError>);
  });

  it('rejects a response that does not end with a closed final event', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(makeJsonlResponse([
      { event: 'audio', audio: Buffer.from('audio').toString('base64') },
      { event: 'final', is_final: true, reason: 'TTS_STREAM_FINAL_REASON_FLUSHED' },
    ])) as unknown as typeof fetch;

    await expect(new TtsClient({ apiKey: 'test-key' }).synthesize({
      text: '测试。',
      speaker: 'multi_female_vv_v3_uranus_bigtts',
    })).rejects.toMatchObject({ name: 'PAIError', exitCode: ExitCode.API_ERROR });
  });

  it('rejects malformed JSONL response lines', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response('not-json\n', { status: 200 })) as unknown as typeof fetch;

    await expect(new TtsClient({ apiKey: 'test-key' }).synthesize({
      text: '测试。',
      speaker: 'multi_female_vv_v3_uranus_bigtts',
    })).rejects.toMatchObject({ name: 'PAIError', exitCode: ExitCode.API_ERROR });
  });
});
