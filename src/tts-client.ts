import { randomUUID } from 'node:crypto';
import { PAIError, ExitCode } from './types.js';

export type TtsAudioFormat = 'mp3' | 'ogg_opus' | 'pcm';

export interface TtsClientConfig {
  apiKey: string;
  baseUrl?: string;
  resourceId?: string;
  timeoutMs?: number;
}

export interface TtsRequest {
  text: string;
  /** 本次合成使用的音色 ID，逐请求透传给供应商。 */
  speaker: string;
  format?: TtsAudioFormat;
  sampleRate?: number;
  speechRate?: number;
  loudnessRate?: number;
  emotion?: string;
  emotionScale?: number;
  contextText?: string;
}

export interface TtsWordAlignment {
  word: string;
  startTime: number;
  endTime: number;
  confidence?: number;
}

export interface TtsSentenceAlignment {
  text: string;
  words: TtsWordAlignment[];
}

export interface TtsGenerationResponse {
  audio: Uint8Array;
  sentences: TtsSentenceAlignment[];
  usage?: { textWords?: number };
  logId?: string;
}

interface SseMessage {
  event: string;
  data: string;
}

const DEFAULT_BASE_URL = 'https://openspeech.bytedance.com/api/v3';
export const DEFAULT_TTS_RESOURCE_ID = 'seed-tts-2.0';

function resolveEndpoint(baseUrl?: string): string {
  const base = (baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
  if (base.endsWith('/tts/unidirectional/sse'))
    return base;
  return `${base}/tts/unidirectional/sse`;
}

async function* readSseMessages(body: ReadableStream<Uint8Array>): AsyncGenerator<SseMessage> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let event = '';
  const data: string[] = [];
  let streamEnded = false;

  const takeLine = (line: string): SseMessage | undefined => {
    const normalized = line.endsWith('\r') ? line.slice(0, -1) : line;
    if (normalized === '') {
      if (data.length === 0) {
        event = '';
        return undefined;
      }
      const message = { event, data: data.join('\n') };
      event = '';
      data.length = 0;
      return message;
    }
    if (normalized.startsWith(':'))
      return undefined;

    const separator = normalized.indexOf(':');
    const field = separator < 0 ? normalized : normalized.slice(0, separator);
    let value = separator < 0 ? '' : normalized.slice(separator + 1);
    if (value.startsWith(' '))
      value = value.slice(1);

    if (field === 'event')
      event = value;
    else if (field === 'data')
      data.push(value);
    return undefined;
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      if (done)
        streamEnded = true;

      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const message = takeLine(buffer.slice(0, newline));
        buffer = buffer.slice(newline + 1);
        if (message)
          yield message;
        newline = buffer.indexOf('\n');
      }

      if (!done)
        continue;
      if (buffer.length > 0) {
        const message = takeLine(buffer);
        if (message)
          yield message;
      }
      const finalMessage = takeLine('');
      if (finalMessage)
        yield finalMessage;
      return;
    }
  } finally {
    if (!streamEnded)
      await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function parseSentence(value: unknown): TtsSentenceAlignment | undefined {
  if (typeof value !== 'object' || value === null)
    return undefined;
  const sentence = value as Record<string, unknown>;
  if (typeof sentence.text !== 'string')
    return undefined;

  const words = Array.isArray(sentence.words)
    ? sentence.words.flatMap((item): TtsWordAlignment[] => {
        if (typeof item !== 'object' || item === null)
          return [];
        const word = item as Record<string, unknown>;
        if (
          typeof word.word !== 'string' ||
          typeof word.startTime !== 'number' ||
          typeof word.endTime !== 'number'
        )
          return [];
        return [{
          word: word.word,
          startTime: word.startTime,
          endTime: word.endTime,
          ...(typeof word.confidence === 'number' ? { confidence: word.confidence } : {}),
        }];
      })
    : [];

  return { text: sentence.text, words };
}

/** 豆包语音合成 2.0 的 SSE 传输在 CLI 内部聚合为完整音频和字幕对齐结果。 */
export class TtsClient {
  private readonly apiKey: string;
  private readonly endpoint: string;
  private readonly resourceId: string;
  private readonly timeoutMs: number;

  constructor(config: TtsClientConfig) {
    this.apiKey = config.apiKey;
    this.endpoint = resolveEndpoint(config.baseUrl);
    this.resourceId = config.resourceId ?? DEFAULT_TTS_RESOURCE_ID;
    this.timeoutMs = config.timeoutMs ?? 30 * 60 * 1000;
  }

  async synthesize(request: TtsRequest, signal?: AbortSignal): Promise<TtsGenerationResponse> {
    if (!request.text.trim())
      throw new PAIError('TTS input text cannot be empty', ExitCode.ARGUMENT_ERROR);
    if (!request.speaker.trim())
      throw new PAIError('TTS speaker cannot be empty', ExitCode.ARGUMENT_ERROR);
    if (!this.apiKey)
      throw new PAIError('No API key configured for TTS provider', ExitCode.ARGUMENT_ERROR);

    const audioParams: Record<string, unknown> = {
      format: request.format ?? 'mp3',
      sample_rate: request.sampleRate ?? 24000,
      enable_subtitle: true,
    };
    if (request.speechRate !== undefined)
      audioParams.speech_rate = request.speechRate;
    if (request.loudnessRate !== undefined)
      audioParams.loudness_rate = request.loudnessRate;
    if (request.emotion !== undefined)
      audioParams.emotion = request.emotion;
    if (request.emotionScale !== undefined)
      audioParams.emotion_scale = request.emotionScale;

    const additions: Record<string, unknown> = {};
    if (request.contextText !== undefined)
      additions.context_texts = [request.contextText];

    const reqParams: Record<string, unknown> = {
      text: request.text,
      speaker: request.speaker,
      audio_params: audioParams,
    };
    if (Object.keys(additions).length > 0)
      reqParams.additions = additions;

    const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
    const requestSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;

    let response: Response;
    try {
      response = await fetch(this.endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
          'X-Api-Key': this.apiKey,
          'X-Api-Resource-Id': this.resourceId,
          'X-Api-Request-Id': randomUUID(),
        },
        body: JSON.stringify({
          user: { uid: 'pai-cli' },
          req_params: reqParams,
        }),
        signal: requestSignal,
      });
    } catch (error) {
      throw new PAIError(
        `Network error calling TTS API: ${error instanceof Error ? error.message : String(error)}`,
        ExitCode.RUNTIME_ERROR,
        { endpoint: this.endpoint },
      );
    }

    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new PAIError(
        `TTS API error (${response.status}): ${detail || response.statusText}`,
        ExitCode.API_ERROR,
        { status: response.status, detail: detail.slice(0, 1000) },
      );
    }
    if (!response.body)
      throw new PAIError('TTS API returned an empty response stream', ExitCode.API_ERROR);

    const audioChunks: Buffer[] = [];
    const sentences: TtsSentenceAlignment[] = [];
    const subtitleSentences: TtsSentenceAlignment[] = [];
    let textWords: number | undefined;
    let finished = false;
    const logId = response.headers.get('X-Tt-Logid') ?? undefined;

    try {
      for await (const message of readSseMessages(response.body)) {
        if (message.data === '[DONE]') {
          finished = true;
          continue;
        }

        let payload: Record<string, unknown>;
        try {
          const parsed: unknown = JSON.parse(message.data);
          if (typeof parsed !== 'object' || parsed === null)
            throw new Error('Expected a JSON object');
          payload = parsed as Record<string, unknown>;
        } catch (error) {
          throw new PAIError(
            `Invalid TTS SSE response: ${error instanceof Error ? error.message : String(error)}`,
            ExitCode.API_ERROR,
          );
        }

        const event = message.event || String(payload.event ?? '');
        const code = typeof payload.code === 'number' ? payload.code : undefined;
        if (code !== undefined && code !== 0 && code !== 20000000) {
          throw new PAIError(
            `TTS synthesis failed (${code}): ${String(payload.message ?? 'Unknown TTS error')}`,
            ExitCode.API_ERROR,
            { code, logId },
          );
        }

        if (event === '153' || event === '151')
          throw new PAIError(
            `TTS session failed: ${String(payload.message ?? 'The service ended the session with an error')}`,
            ExitCode.API_ERROR,
            { event, logId },
          );

        if (event === '352' && typeof payload.data === 'string')
          audioChunks.push(Buffer.from(payload.data, 'base64'));

        if (event === '351') {
          const sentence = parseSentence(payload.sentence);
          if (sentence) sentences.push(sentence);
        }

        if (event === '364') {
          const sentence = parseSentence(payload.sentence);
          if (sentence) subtitleSentences.push(sentence);
        }

        if (event === '152' || code === 20000000) {
          finished = true;
          if (typeof payload.usage === 'object' && payload.usage !== null) {
            const usage = payload.usage as Record<string, unknown>;
            if (typeof usage.text_words === 'number')
              textWords = usage.text_words;
          }
        }
      }
    } catch (error) {
      if (error instanceof PAIError) throw error;
      throw new PAIError(
        `Failed while reading TTS response: ${error instanceof Error ? error.message : String(error)}`,
        ExitCode.RUNTIME_ERROR,
        { endpoint: this.endpoint, logId },
      );
    }

    if (!finished)
      throw new PAIError('TTS response ended before the session completed', ExitCode.API_ERROR, { logId });

    const audio = Buffer.concat(audioChunks);
    if (audio.length === 0)
      throw new PAIError('TTS response completed without audio data', ExitCode.API_ERROR, { logId });

    return {
      audio,
      sentences: subtitleSentences.length > 0 ? subtitleSentences : sentences,
      ...(textWords !== undefined ? { usage: { textWords } } : {}),
      ...(logId ? { logId } : {}),
    };
  }
}
