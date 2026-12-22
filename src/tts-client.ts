import { randomUUID } from 'node:crypto';
import { PAIError, ExitCode } from './types.js';

/** TTS 音频编码格式。 */
export type TtsAudioFormat = 'mp3' | 'ogg_opus' | 'pcm';

/** TTS API 配置；密钥只用于请求认证，不进入合成结果。 */
export interface TtsClientConfig {
  /** 火山引擎 API key。 */
  apiKey: string;
  /** 可选服务基址；未提供时使用火山引擎 Speech v3 默认地址。 */
  baseUrl?: string;
  /** TTS 资源 ID；未提供时使用默认资源。 */
  resourceId?: string;
  /** 单次 SSE 合成请求的超时毫秒数。 */
  timeoutMs?: number;
}

/** 单次 TTS 合成输入文本；接口不携带源文本字符位置。 */
export interface TtsRequest {
  /** 实际送入 TTS 的口播文本，通常是调用方拼接后的完整文本。 */
  text: string;
  /** 本次合成使用的音色 ID，逐请求透传给供应商。 */
  speaker: string;
  /** 输出音频格式。 */
  format?: TtsAudioFormat;
  /** 输出采样率，单位 Hz。 */
  sampleRate?: number;
  /** 供应商语速参数，按其配置原样透传；PAI 不换算语速。 */
  speechRate?: number;
  /** 供应商响度参数，按其配置原样透传。 */
  loudnessRate?: number;
  /** 供应商情感参数，按其配置原样透传。 */
  emotion?: string;
  /** 供应商情感强度参数，按其配置原样透传。 */
  emotionScale?: number;
  /** 可选上下文文本，透传至供应商的 context_texts；不替代 text。 */
  contextText?: string;
}

/** TTS 服务返回的一个带时间范围的文本片段，不是原输入中的字符区间。 */
export interface TtsWordAlignment {
  /** 服务返回的词/文本片段；可能经过读音或文本规范化，不保证与输入逐字相同。 */
  word: string;
  /** 服务原始起始时间数值；单位沿用服务返回值，本接口不声明秒或毫秒，也不重定位到整段音频时间轴。 */
  startTime: number;
  /** 服务原始结束时间数值；单位沿用服务返回值，本接口不声明秒或毫秒，也不重定位到整段音频时间轴。 */
  endTime: number;
  /** 服务可选的对齐置信度，PAI 不重新标定其数值。 */
  confidence?: number;
}

/** TTS 服务返回的句子文本及其词级 timing，不保证逐字复制请求文本。 */
export interface TtsSentenceAlignment {
  /** 服务返回的句子/字幕文本，可能与请求文本有少量规范化差异。 */
  text: string;
  /** 此句对应的词级 timing；可能为空或不完整，调用方需按自身契约校验覆盖率。 */
  words: TtsWordAlignment[];
}

/** 一次 SSE 合成的音频、可用对齐结果和可选的计量/排查信息。 */
export interface TtsGenerationResponse {
  /** 按请求格式编码、由 SSE 音频块拼接而成的完整音频。 */
  audio: Uint8Array;
  /** 从 364 TTSSubtitle 与 351 Sentence 事件中选择的较完整一组；不合并两组，也不含 source offsets。 */
  sentences: TtsSentenceAlignment[];
  /** 服务返回的文本计量信息。 */
  usage?: { textWords?: number };
  /** 服务端请求日志 ID，可用于供应商侧排查。 */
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

interface WordTimingCoverage {
  expectedChars: number;
  coveredChars: number;
  completeChars: number;
  wordCount: number;
}

function comparableTtsText(text: string): string {
  return text.normalize('NFC').replace(/[\s\p{P}]+/gu, '');
}

/** 估计逐词时间戳覆盖了句子多少文本；只比较文本，不泄漏或改写原句。 */
function wordTimingCoverage(sentence: TtsSentenceAlignment): WordTimingCoverage {
  const expected = comparableTtsText(sentence.text);
  const timedText = comparableTtsText(sentence.words.map((word) => word.word).join(''));
  let coveredChars = 0;
  while (coveredChars < expected.length && coveredChars < timedText.length && expected[coveredChars] === timedText[coveredChars])
    coveredChars += 1;
  const complete = expected.length > 0 && timedText === expected;
  return {
    expectedChars: expected.length,
    coveredChars,
    completeChars: complete ? expected.length : 0,
    wordCount: sentence.words.length,
  };
}

function compareSentenceTimingCoverage(left: TtsSentenceAlignment, right: TtsSentenceAlignment): number {
  const a = wordTimingCoverage(left);
  const b = wordTimingCoverage(right);
  if (a.completeChars !== b.completeChars) return Math.sign(a.completeChars - b.completeChars);
  if (a.expectedChars > 0 && b.expectedChars > 0) {
    const ratioDifference = a.coveredChars * b.expectedChars - b.coveredChars * a.expectedChars;
    if (ratioDifference !== 0) return Math.sign(ratioDifference);
  }
  return Math.sign(a.wordCount - b.wordCount);
}

/** 汇总句子覆盖质量，避免流分句边界不同导致仅按事件数量择优。 */
function compareStreamTimingCoverage(left: readonly TtsSentenceAlignment[], right: readonly TtsSentenceAlignment[]): number {
  const score = (sentences: readonly TtsSentenceAlignment[]) => sentences.reduce((total, sentence) => {
    const coverage = wordTimingCoverage(sentence);
    return {
      expectedChars: total.expectedChars + coverage.expectedChars,
      coveredChars: total.coveredChars + coverage.coveredChars,
      completeChars: total.completeChars + coverage.completeChars,
      wordCount: total.wordCount + coverage.wordCount,
    };
  }, { expectedChars: 0, coveredChars: 0, completeChars: 0, wordCount: 0 });
  const a = score(left);
  const b = score(right);
  if (a.completeChars !== b.completeChars) return Math.sign(a.completeChars - b.completeChars);
  if (a.expectedChars > 0 && b.expectedChars > 0) {
    const ratioDifference = a.coveredChars * b.expectedChars - b.coveredChars * a.expectedChars;
    if (ratioDifference !== 0) return Math.sign(ratioDifference);
  }
  return Math.sign(a.wordCount - b.wordCount);
}

/** 364 与 351 都返回字幕时，优先选择词时间覆盖更完整的流。 */
function selectSentenceAlignments(
  subtitleSentences: readonly TtsSentenceAlignment[],
  sentences: readonly TtsSentenceAlignment[],
): TtsSentenceAlignment[] {
  if (subtitleSentences.length === 0) return [...sentences];
  if (sentences.length === 0) return [...subtitleSentences];

  const sameSentenceSequence = subtitleSentences.length === sentences.length
    && subtitleSentences.every((sentence, index) => comparableTtsText(sentence.text) === comparableTtsText(sentences[index]!.text));
  if (sameSentenceSequence)
    return subtitleSentences.map((sentence, index) =>
      compareSentenceTimingCoverage(sentence, sentences[index]!) >= 0 ? sentence : sentences[index]!,
    );

  return compareStreamTimingCoverage(subtitleSentences, sentences) >= 0
    ? [...subtitleSentences]
    : [...sentences];
}

/**
 * 豆包语音合成 SSE 适配器。
 * 单次请求同时收集 352 音频块、351 Sentence 和 364 TTSSubtitle 数据；两路字幕不拼接，按词文本覆盖率择优。
 * 返回的句子/词文本是供应商 timing 数据，不是原输入字符区间，也不携带业务侧标识。时间数值原样透传，不保证为秒或毫秒，也不重定位句子时间轴。
 */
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

  /**
   * 合成一个完整 text 请求，并聚合 SSE 音频与最佳可用句子/词 timing。
   * 返回的 sentence.text/word 是供应商给出的口播文本表示，可能经规范化；不保证逐字等于 request.text，也不带 source offset。
   * startTime/endTime 原样透传，调用方负责确认时间单位、连续性和对齐覆盖率；本函数不按句子重置值加偏移。
   * @param request 单次口播文本、音色和供应商音频选项。
   * @param signal 可选取消信号。
   * @returns 完整音频、供应商句子/词 timing，以及服务可选计量和 logId。
   */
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
      sentences: selectSentenceAlignments(subtitleSentences, sentences),
      ...(textWords !== undefined ? { usage: { textWords } } : {}),
      ...(logId ? { logId } : {}),
    };
  }
}
