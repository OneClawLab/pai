import type { PAIConfig, TtsOptions } from './types.js';
import { PAIError, ExitCode } from './types.js';
import { DEFAULT_TTS_RESOURCE_ID } from './tts-client.js';

export const DEFAULT_TTS_MODEL = DEFAULT_TTS_RESOURCE_ID;

/** 解析 TTS 凭证 profile 和资源 ID。 */
export function resolveTtsModel(
  options: TtsOptions,
  config: PAIConfig,
): { provider: string; model: string } {
  const provider = options.provider ?? config.defaultTtsProvider;
  if (!provider)
    throw new PAIError(
      'No TTS provider specified and no default TTS provider configured',
      ExitCode.ARGUMENT_ERROR,
    );

  return {
    provider,
    model: options.model ?? config.defaultTtsModel ?? DEFAULT_TTS_MODEL,
  };
}
