import { randomUUID } from 'node:crypto';
import { PAIError, ExitCode } from './types.js';

/** TTS 音频编码格式。 */
export type TtsAudioFormat = 'mp3' | 'ogg_opus' | 'pcm';

/** TTS API 配置；密钥只用于请求认证，不进入合成结果。 */
export interface TtsClientConfig {
  /** 火山引擎 API key。 */
  apiKey: string;
  /** 可选服务基址；支持域名或以 /api/v3 结尾的 API 基址。 */
  baseUrl?: string;
  /** TTS 3.0 模型 ID。 */
  modelId?: string;
  /** @deprecated 使用 modelId；该值仍作为 TTS 3.0 model_id 发送。 */
  resourceId?: string;
  /** 单次 HTTP 流式合成请求的超时毫秒数。 */
  timeoutMs?: number;
}

/** 单次 TTS 合成输入；保持既有 sentence/word 对齐结果契约。 */
export interface TtsRequest {
  /** 实际送入 TTS 的口播文本，通常是调用方拼接后的完整文本。 */
  text: string;
  /** TTS 3.0 音色 ID。 */
  speaker: string;
  /** 输出音频格式。 */
  format?: TtsAudioFormat;
  /** 输出采样率，单位 Hz；ogg_opus 固定为 48000 Hz。 */
  sampleRate?: number;
  /** 旧 CLI 语速范围 -50..100；按线性比例映射为 TTS 3.0 speed 0.5..2.0。 */
  speechRate?: number;
  /** 旧 CLI 响度范围 -50..100；按线性比例映射为 TTS 3.0 volume 0.5..2.0。 */
  loudnessRate?: number;
  /** 表达指令；映射到 TTS 3.0 voice_settings.instructions。 */
  emotion?: string;
  /** 情绪强度指令；映射到 TTS 3.0 voice_settings.instructions。 */
  emotionScale?: number;
  /** 旧版上下文指令；映射到 TTS 3.0 voice_settings.instructions。 */
  contextText?: string;
}

/** TTS 服务返回的一个带时间范围的文本片段，不是原输入中的字符区间。 */
export interface TtsWordAlignment {
  /** 服务返回的词/文本片段；可能经过读音或文本规范化，不保证与输入逐字相同。 */
  word: string;
  /** TTS 3.0 返回的起始时间，单位为秒；不重定位到整段音频时间轴。 */
  startTime: number;
  /** TTS 3.0 返回的结束时间，单位为秒；不重定位到整段音频时间轴。 */
  endTime: number;
  /** 服务可选的对齐置信度，PAI 不重新标定其数值。 */
  confidence?: number;
}

/** TTS 服务返回的文本片段及其词级 timing，不保证逐字复制请求文本。 */
export interface TtsSentenceAlignment {
  /** 对齐事件返回的文本片段；分段粒度由供应商决定。 */
  text: string;
  /** 此片段对应的词级 timing；可能为空或不完整，调用方需按自身契约校验覆盖率。 */
  words: TtsWordAlignment[];
}

/** 一次 HTTP JSONL 合成的音频、可用对齐结果和可选排查信息。 */
export interface TtsGenerationResponse {
  /** 按请求格式编码、由 JSONL audio 事件拼接而成的完整音频。 */
  audio: Uint8Array;
  /** 按到达顺序归一化的 alignment 事件；phonemes 不暴露给当前调用方。 */
  sentences: TtsSentenceAlignment[];
  /** 服务返回的文本计量信息；当前 TTS 3.0 HTTP 接口未提供。 */
  usage?: { textWords?: number };
  /** 服务端请求日志 ID，可用于供应商侧排查。 */
  logId?: string;
}

const DEFAULT_BASE_URL = 'https://voice.cn-beijing.volces.com';
export const DEFAULT_TTS_MODEL_ID = 'doubao-seed-tts-3.0';
/** @deprecated 使用 DEFAULT_TTS_MODEL_ID。 */
export const DEFAULT_TTS_RESOURCE_ID = DEFAULT_TTS_MODEL_ID;
const FINAL_CLOSED_REASON = 'TTS_STREAM_FINAL_REASON_CLOSED';

function resolveEndpoint(baseUrl: string | undefined, voiceId: string): string {
  const base = (baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
  const apiBase = base.endsWith('/api/v3') ? base : `${base}/api/v3`;
  return `${apiBase}/text-to-speech/${encodeURIComponent(voiceId)}/streaming`;
}

async function* readJsonlLines(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let streamEnded = false;

  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      if (done) streamEnded = true;

      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, '').trim();
        buffer = buffer.slice(newline + 1);
        if (line !== '') yield line;
        newline = buffer.indexOf('\n');
      }

      if (!done) continue;
      if (buffer.trim() !== '') yield buffer.trim();
      return;
    }
  } finally {
    if (!streamEnded) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function parseAlignment(value: unknown): TtsSentenceAlignment | undefined {
  const alignment = asRecord(value);
  if (alignment === undefined || typeof alignment.text !== 'string') return undefined;

  const words = Array.isArray(alignment.words)
    ? alignment.words.flatMap((item): TtsWordAlignment[] => {
        const word = asRecord(item);
        if (
          word === undefined ||
          typeof word.word !== 'string' ||
          typeof word.startTime !== 'number' ||
          typeof word.endTime !== 'number'
        ) return [];
        return [{
          word: word.word,
          startTime: word.startTime,
          endTime: word.endTime,
          ...(typeof word.confidence === 'number' ? { confidence: word.confidence } : {}),
        }];
      })
    : [];

  return { text: alignment.text, words };
}

function assertRange(value: number | undefined, min: number, max: number, name: string): void {
  if (value !== undefined && (!Number.isFinite(value) || value < min || value > max))
    throw new PAIError(`${name} must be between ${min} and ${max}`, ExitCode.ARGUMENT_ERROR);
}

/** 豆包语音合成大模型 3.0 的 HTTP JSONL 适配器。 */
export class TtsClient {
  private readonly apiKey: string;
  private readonly baseUrl: string | undefined;
  private readonly modelId: string;
  private readonly timeoutMs: number;

  constructor(config: TtsClientConfig) {
    this.apiKey = config.apiKey;
    this.baseUrl = config.baseUrl;
    this.modelId = config.modelId ?? config.resourceId ?? DEFAULT_TTS_MODEL_ID;
    this.timeoutMs = config.timeoutMs ?? 30 * 60 * 1000;
  }

  /**
   * 合成一个完整文本并聚合 JSONL 音频与字词对齐事件。
   * alignment 的时间以秒返回；Ailos 调用链会将其换算为毫秒并校验全局单调性。
   * @param request 单次口播文本、TTS 3.0 音色和音频选项。
   * @param signal 可选取消信号。
   * @returns 完整音频及按供应商分段返回的句子/词 timing。
   */
  async synthesize(request: TtsRequest, signal?: AbortSignal): Promise<TtsGenerationResponse> {
    if (!request.text.trim())
      throw new PAIError('TTS input text cannot be empty', ExitCode.ARGUMENT_ERROR);
    if (!request.speaker.trim())
      throw new PAIError('TTS voice ID cannot be empty', ExitCode.ARGUMENT_ERROR);
    if (!this.apiKey)
      throw new PAIError('No API key configured for TTS provider', ExitCode.ARGUMENT_ERROR);
    assertRange(request.speechRate, -50, 100, 'Speech rate');
    assertRange(request.loudnessRate, -50, 100, 'Loudness rate');
    assertRange(request.emotionScale, 1, 5, 'Emotion scale');

    const format = request.format ?? 'mp3';
    const sampleRate = request.sampleRate ?? (format === 'ogg_opus' ? 48000 : 24000);
    if (format === 'ogg_opus' && sampleRate !== 48000)
      throw new PAIError('ogg_opus requires a 48000 Hz sample rate', ExitCode.ARGUMENT_ERROR);

    const voiceSettings: Record<string, unknown> = {};
    if (request.speechRate !== undefined)
      voiceSettings.speed = 1 + request.speechRate / 100;
    if (request.loudnessRate !== undefined)
      voiceSettings.volume = 1 + request.loudnessRate / 100;
    const instructions = [
      request.emotion,
      request.emotionScale === undefined ? undefined : `Emotion intensity: ${request.emotionScale}/5`,
      request.contextText,
    ].filter((value): value is string => value !== undefined && value.trim() !== '');
    if (instructions.length > 0)
      voiceSettings.instructions = instructions;

    const body: Record<string, unknown> = {
      text: request.text,
      model_id: this.modelId,
      output_format: { format, sample_rate: sampleRate },
      enable_subtitle: true,
      ...(Object.keys(voiceSettings).length === 0 ? {} : { voice_settings: voiceSettings }),
    };
    const endpoint = resolveEndpoint(this.baseUrl, request.speaker);
    const requestId = randomUUID();
    const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
    const requestSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;

    let response: Response;
    try {
      response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Api-Key': this.apiKey,
          'X-Request-Id': requestId,
        },
        body: JSON.stringify(body),
        signal: requestSignal,
      });
    } catch (error) {
      throw new PAIError(
        `Network error calling TTS API: ${error instanceof Error ? error.message : String(error)}`,
        ExitCode.RUNTIME_ERROR,
        { endpoint, requestId },
      );
    }

    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new PAIError(
        `TTS API error (${response.status}): ${detail || response.statusText}`,
        ExitCode.API_ERROR,
        { status: response.status, detail: detail.slice(0, 1000), requestId },
      );
    }
    if (!response.body)
      throw new PAIError('TTS API returned an empty response stream', ExitCode.API_ERROR, { requestId });

    const audioChunks: Buffer[] = [];
    const sentences: TtsSentenceAlignment[] = [];
    let finished = false;
    const logId = response.headers.get('X-Tt-Logid') ?? undefined;

    try {
      for await (const line of readJsonlLines(response.body)) {
        let payload: Record<string, unknown>;
        try {
          const parsed: unknown = JSON.parse(line);
          const record = asRecord(parsed);
          if (record === undefined) throw new Error('Expected a JSON object');
          payload = record;
        } catch (error) {
          throw new PAIError(
            `Invalid TTS JSONL response: ${error instanceof Error ? error.message : String(error)}`,
            ExitCode.API_ERROR,
            { requestId, logId },
          );
        }

        const event = typeof payload.event === 'string' ? payload.event : '';
        if (event === 'audio' && typeof payload.audio === 'string')
          audioChunks.push(Buffer.from(payload.audio, 'base64'));
        else if (event === 'alignment') {
          const sentence = parseAlignment(payload);
          if (sentence !== undefined) sentences.push(sentence);
        } else if (event === 'error') {
          const error = asRecord(payload.error);
          const code = typeof error?.code === 'string' ? error.code : undefined;
          const message = typeof error?.message === 'string' ? error.message : 'Unknown TTS error';
          const providerRequestId = typeof error?.request_id === 'string' ? error.request_id : requestId;
          throw new PAIError(
            `TTS synthesis failed${code ? ` (${code})` : ''}: ${message}`,
            ExitCode.API_ERROR,
            { ...(code ? { code } : {}), requestId: providerRequestId, logId },
          );
        } else if (event === 'final') {
          finished = payload.is_final === true && payload.reason === FINAL_CLOSED_REASON;
        }
      }
    } catch (error) {
      if (error instanceof PAIError) throw error;
      throw new PAIError(
        `Failed while reading TTS response: ${error instanceof Error ? error.message : String(error)}`,
        ExitCode.RUNTIME_ERROR,
        { endpoint, requestId, logId },
      );
    }

    if (!finished)
      throw new PAIError('TTS response ended before the session completed', ExitCode.API_ERROR, { requestId, logId });

    const audio = Buffer.concat(audioChunks);
    if (audio.length === 0)
      throw new PAIError('TTS response completed without audio data', ExitCode.API_ERROR, { requestId, logId });

    return {
      audio,
      sentences,
      ...(logId ? { logId } : {}),
    };
  }
}
