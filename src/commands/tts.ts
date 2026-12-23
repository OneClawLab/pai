import { writeFile } from 'node:fs/promises';
import type { TtsOptions } from '../types.js';
import { PAIError, ExitCode } from '../types.js';
import { ConfigurationManager } from '../config-manager.js';
import { InputResolver } from '../input-resolver.js';
import { OutputFormatter } from '../output-formatter.js';
import { TtsClient, type TtsAudioFormat, type TtsGenerationResponse } from '../tts-client.js';
import { resolveTtsModel } from '../tts-model-resolver.js';

const AUDIO_FORMATS = new Set<TtsAudioFormat>(['mp3', 'ogg_opus', 'pcm']);
const SAMPLE_RATES = new Set([8000, 16000, 22050, 24000, 32000, 44100, 48000]);
const DEFAULT_SPEAKER = 'multi_female_vv_v3_uranus_bigtts';

/** 读取输入、调用豆包 TTS 并按 CLI 输出模式交付音频与对齐结果。 */
export async function handleTtsCommand(
  text: string | undefined,
  options: TtsOptions,
): Promise<void> {
  const configManager = new ConfigurationManager(options);
  const inputResolver = new InputResolver();
  const outputFormatter = new OutputFormatter(options.json, options.quiet ?? false);

  try {
    const config = await configManager.loadConfig();
    const { provider: providerName, model: modelName } = resolveTtsModel(options, config);
    const providerConfig = config.providers.find((provider) => provider.name === providerName);
    if (!providerConfig)
      throw new PAIError(
        `Provider not found: ${providerName}`,
        ExitCode.ARGUMENT_ERROR,
        { provider: providerName },
      );

    const hasExplicitInput = text !== undefined || options.inputFile !== undefined;
    const stdinAvailable = !process.stdin.isTTY && !hasExplicitInput;
    const sourceCount = [text !== undefined, stdinAvailable, options.inputFile !== undefined]
      .filter(Boolean)
      .length;
    if (sourceCount > 1)
      throw new PAIError(
        'Multiple input sources specified',
        ExitCode.ARGUMENT_ERROR,
        { message: 'Provide input via argument, stdin, or --input-file (only one)' },
      );

    let inputText: string;
    if (text !== undefined)
      inputText = text;
    else if (options.inputFile)
      inputText = await inputResolver.resolveUserInput({ file: options.inputFile }) as string;
    else if (stdinAvailable)
      inputText = await inputResolver.resolveUserInput({ stdin: true }) as string;
    else
      throw new PAIError(
        'No input text provided',
        ExitCode.ARGUMENT_ERROR,
        { message: 'Provide text via argument, stdin, or --input-file' },
      );

    if (!inputText.trim())
      throw new PAIError('TTS input text cannot be empty', ExitCode.ARGUMENT_ERROR);

    const format = options.format ?? 'mp3';
    if (!AUDIO_FORMATS.has(format as TtsAudioFormat))
      throw new PAIError(
        `Invalid audio format: ${format}. Valid formats: ${[...AUDIO_FORMATS].join(', ')}`,
        ExitCode.ARGUMENT_ERROR,
      );

    const sampleRate = options.sampleRate ?? (format === 'ogg_opus' ? 48000 : 24000);
    if (!SAMPLE_RATES.has(sampleRate))
      throw new PAIError(
        `Invalid sample rate: ${sampleRate}. Valid rates: ${[...SAMPLE_RATES].join(', ')}`,
        ExitCode.ARGUMENT_ERROR,
      );
    if (format === 'ogg_opus' && sampleRate !== 48000)
      throw new PAIError('ogg_opus requires a 48000 Hz sample rate', ExitCode.ARGUMENT_ERROR);

    if (options.speechRate !== undefined && (options.speechRate < -50 || options.speechRate > 100))
      throw new PAIError('Speech rate must be between -50 and 100', ExitCode.ARGUMENT_ERROR);
    if (options.loudnessRate !== undefined && (options.loudnessRate < -50 || options.loudnessRate > 100))
      throw new PAIError('Loudness rate must be between -50 and 100', ExitCode.ARGUMENT_ERROR);
    if (options.emotionScale !== undefined && (options.emotionScale < 1 || options.emotionScale > 5))
      throw new PAIError('Emotion scale must be between 1 and 5', ExitCode.ARGUMENT_ERROR);

    const apiKey = await configManager.resolveCredentials(providerName, undefined);
    outputFormatter.writeProgress({
      type: 'start',
      data: { provider: providerName, model: modelName, speaker: options.voice ?? DEFAULT_SPEAKER, format },
    });

    const client = new TtsClient({
      apiKey,
      modelId: modelName,
      ...(providerConfig.baseUrl ? { baseUrl: providerConfig.baseUrl } : {}),
    });
    const response = await client.synthesize({
      text: inputText,
      speaker: options.voice ?? DEFAULT_SPEAKER,
      format: format as TtsAudioFormat,
      sampleRate,
      ...(options.speechRate !== undefined ? { speechRate: options.speechRate } : {}),
      ...(options.loudnessRate !== undefined ? { loudnessRate: options.loudnessRate } : {}),
      ...(options.emotion ? { emotion: options.emotion } : {}),
      ...(options.emotionScale !== undefined ? { emotionScale: options.emotionScale } : {}),
      ...(options.contextText ? { contextText: options.contextText } : {}),
    });

    const alignmentAvailable = response.sentences.some((sentence) => sentence.words.length > 0);
    if (!alignmentAvailable) {
      const message = 'TTS returned audio without text alignment; the selected language or voice may not support subtitle timestamps.';
      if (options.json)
        process.stderr.write(JSON.stringify({ type: 'warning', data: { message } }) + '\n');
      else
        process.stderr.write(`Warning: ${message}\n`);
    }

    if (options.output) {
      try {
        await writeFile(options.output, response.audio);
      } catch (error) {
        throw new PAIError(
          `Failed to write audio file: ${error instanceof Error ? error.message : String(error)}`,
          ExitCode.IO_ERROR,
          { path: options.output },
        );
      }
    }

    if (options.alignmentOutput) {
      await writeAlignmentFile(options.alignmentOutput, response, {
        model: modelName,
        speaker: options.voice ?? DEFAULT_SPEAKER,
        format,
      });
    }

    outputFormatter.writeProgress({
      type: 'complete',
      data: {
        model: modelName,
        audioBytes: response.audio.byteLength,
        alignedSentences: response.sentences.length,
        alignedWords: response.sentences.reduce((count, sentence) => count + sentence.words.length, 0),
        ...(response.usage ? { usage: response.usage } : {}),
      },
    });

    if (options.json) {
      process.stdout.write(JSON.stringify({
        model: modelName,
        speaker: options.voice ?? DEFAULT_SPEAKER,
        format,
        audio: options.output
          ? { path: options.output, bytes: response.audio.byteLength }
          : { base64: Buffer.from(response.audio).toString('base64'), bytes: response.audio.byteLength },
        sentences: response.sentences,
        alignmentAvailable,
        ...(response.usage ? { usage: response.usage } : {}),
        ...(response.logId ? { logId: response.logId } : {}),
      }) + '\n');
    } else if (options.output) {
      process.stdout.write(options.output + '\n');
    } else {
      process.stdout.write(Buffer.from(response.audio));
    }
  } catch (error) {
    const paiError = error instanceof PAIError
      ? error
      : new PAIError(
          error instanceof Error ? error.message : String(error),
          ExitCode.RUNTIME_ERROR,
          { originalError: String(error) },
        );
    outputFormatter.writeError(paiError);
    process.exitCode = paiError.exitCode;
  }
}

async function writeAlignmentFile(
  path: string,
  response: TtsGenerationResponse,
  metadata: { model: string; speaker: string; format: string },
): Promise<void> {
  try {
    await writeFile(path, JSON.stringify({
      ...metadata,
      sentences: response.sentences,
      ...(response.usage ? { usage: response.usage } : {}),
    }, null, 2) + '\n', 'utf-8');
  } catch (error) {
    throw new PAIError(
      `Failed to write alignment file: ${error instanceof Error ? error.message : String(error)}`,
      ExitCode.IO_ERROR,
      { path },
    );
  }
}
